// apps/api/src/modules/timesheet/import/normalize.ts —— 日期 / 工时 / 单价 / 姓名 / 身份证 / 出勤归一化（纯函数，P9）
// 口径见 docs/W3工时导入设计方案.md §5.3；金额只经 Money（整数分，禁 float / toFixed）。
import { Money } from "@wl/shared";
import { maskId } from "../../../common/pii.js";
import type { RawCell } from "./template.js";

const SPACES = /[\u3000\u00a0]/g;
const RAW_VALUE_MAX_LENGTH = 64;
const MAX_HOURS_HALF_STEPS = 48;
const MAX_RATE_CENTS = 1_000_000;
const DATE_MIN_YEAR = 2000;
const DATE_MAX_YEAR = 2099;
const HOURS_SUFFIX = /(小时|时|h|H)$/;

/** 文本化并 trim（全角空格 / NBSP 视为空格）；Date 取 UTC 日期部分。 */
export function trimCell(value: RawCell): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString().slice(0, 10);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return String(value).replace(SPACES, " ").trim();
}

export function normalizeName(value: RawCell): string | null {
  if (value === null || value === undefined || value instanceof Date) return null;
  const text = String(value).replace(SPACES, " ").trim();
  return text === "" ? null : text;
}

export type IdNoResult =
  | { ok: true; idLast4: string | null; masked: string | null }
  | { ok: false; code: "ID_NO_INVALID" };

/** 身份证号只取末 4 位并给掩码；不校验 18 位校验位（兼容脱敏样本），原文不落库。 */
export function normalizeIdNo(value: RawCell): IdNoResult {
  if (value === null || value === undefined) return { ok: true, idLast4: null, masked: null };
  if (value instanceof Date || typeof value === "boolean") return { ok: false, code: "ID_NO_INVALID" };
  if (typeof value === "number" && !Number.isInteger(value)) return { ok: false, code: "ID_NO_INVALID" };
  const text = String(value).replace(SPACES, " ").trim();
  if (text === "") return { ok: true, idLast4: null, masked: null };
  if (/[eE]/.test(text)) return { ok: false, code: "ID_NO_INVALID" };
  if (text.length < 4) return { ok: false, code: "ID_NO_INVALID" };
  return { ok: true, idLast4: text.slice(-4), masked: maskId(text) };
}

export type DateResult = { ok: true; date: string } | { ok: false; code: "DATE_INVALID" };

const num = (s: string | undefined): number => (s === undefined ? Number.NaN : Number(s));

function isValidDateParts(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < DATE_MIN_YEAR || year > DATE_MAX_YEAR) return false;
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

function buildDate(year: number, month: number, day: number): DateResult {
  if (!isValidDateParts(year, month, day)) return { ok: false, code: "DATE_INVALID" };
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return { ok: false, code: "DATE_INVALID" };
  }
  const y = String(year).padStart(4, "0");
  const m = String(month).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return { ok: true, date: `${y}-${m}-${dd}` };
}

function parseDateText(text: string, periodYear: number): DateResult {
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  if (m !== null) return buildDate(num(m[1]), num(m[2]), num(m[3]));
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
  if (m !== null) return buildDate(num(m[1]), num(m[2]), num(m[3]));
  m = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(text);
  if (m !== null) return buildDate(num(m[1]), num(m[2]), num(m[3]));
  m = /^(\d{1,2})月(\d{1,2})日$/.exec(text);
  if (m !== null) return buildDate(periodYear, num(m[1]), num(m[2]));
  return { ok: false, code: "DATE_INVALID" };
}

/** 工作日期归一化为 YYYY-MM-DD；`M月D日` 用账期年份补全；范围 2000—2099。 */
export function normalizeDate(value: RawCell, periodYear: number): DateResult {
  if (value === null || value === undefined) return { ok: false, code: "DATE_INVALID" };
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return { ok: false, code: "DATE_INVALID" };
    return buildDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
  }
  if (typeof value !== "string") return { ok: false, code: "DATE_INVALID" };
  return parseDateText(value.replace(SPACES, " ").trim(), periodYear);
}

export function isInPeriod(date: string, period: string): boolean {
  return date.slice(0, 7) === period;
}

export type HoursResult =
  | { ok: true; hoursHalfStep: number }
  | { ok: false; code: "HOURS_REQUIRED" | "HOURS_INVALID" | "HOURS_STEP" | "HOURS_RANGE" };

function parseHoursNumber(value: RawCell): { ok: true; hours: number } | { ok: false; code: "HOURS_REQUIRED" | "HOURS_INVALID" } {
  if (value === null || value === undefined) return { ok: false, code: "HOURS_REQUIRED" };
  if (typeof value === "number") {
    return Number.isFinite(value) ? { ok: true, hours: value } : { ok: false, code: "HOURS_INVALID" };
  }
  if (typeof value !== "string") return { ok: false, code: "HOURS_INVALID" };
  const trimmed = value.replace(SPACES, " ").replace(/\s+/g, "");
  if (trimmed === "") return { ok: false, code: "HOURS_REQUIRED" };
  const text = trimmed.replace(HOURS_SUFFIX, "");
  if (!/^[+-]?\d+(\.\d+)?$/.test(text)) return { ok: false, code: "HOURS_INVALID" };
  const hours = Number(text);
  return Number.isFinite(hours) ? { ok: true, hours } : { ok: false, code: "HOURS_INVALID" };
}

/** 工时 → 半时步长（0.5h = 1 步，合法 1—48 步即 0.5—24 小时）。 */
export function normalizeHours(value: RawCell): HoursResult {
  const parsed = parseHoursNumber(value);
  if (!parsed.ok) return parsed;
  const { hours } = parsed;
  if (hours <= 0 || hours > 24) return { ok: false, code: "HOURS_RANGE" };
  const twice = hours * 2;
  const steps = Math.round(twice);
  if (Math.abs(twice - steps) > 1e-9) return { ok: false, code: "HOURS_STEP" };
  if (steps < 1 || steps > MAX_HOURS_HALF_STEPS) return { ok: false, code: "HOURS_RANGE" };
  return { ok: true, hoursHalfStep: steps };
}

export type RateResult = { ok: true; rateCents: number | null } | { ok: false; code: "RATE_INVALID" };

/** 行内单价 → 整数分；空 → null（用请求默认单价）；0—1,000,000 分。 */
export function normalizeRate(value: RawCell): RateResult {
  if (value === null || value === undefined) return { ok: true, rateCents: null };
  if (value instanceof Date || typeof value === "boolean") return { ok: false, code: "RATE_INVALID" };
  let input: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return { ok: false, code: "RATE_INVALID" };
    input = String(value);
  } else {
    input = value.replace(SPACES, " ").replace(/[,\s¥￥元]/g, "");
    if (input === "") return { ok: true, rateCents: null };
  }
  let cents: bigint;
  try {
    cents = Money.parse(input).cents;
  } catch {
    return { ok: false, code: "RATE_INVALID" };
  }
  if (cents < 0n || cents > BigInt(MAX_RATE_CENTS)) return { ok: false, code: "RATE_INVALID" };
  return { ok: true, rateCents: Number(cents) };
}

/** 金额 = 单价 × 半时步长 / 2（Money 银行家舍入，与 money.ts 同口径）。 */
export function calcAmountCents(rateCents: number, hoursHalfStep: number): number {
  if (!Number.isInteger(rateCents) || rateCents < 0) throw new RangeError("RATE_CENTS_INVALID");
  if (!Number.isInteger(hoursHalfStep) || hoursHalfStep < 0 || hoursHalfStep > MAX_HOURS_HALF_STEPS) {
    throw new RangeError("HOURS_HALF_STEP_INVALID");
  }
  const amount = Money.fromCents(BigInt(rateCents)).mulRate(BigInt(hoursHalfStep), 2n);
  return Number(amount.cents);
}

export type AttendanceKind = "present" | "absent" | "invalid" | "empty";

const PRESENT_MARKS = new Set(["√", "✓", "✔", "是", "出勤", "正常", "y", "1"]);
const ABSENT_MARKS = new Set(["×", "✗", "✕", "x", "否", "休", "请假", "缺勤", "0"]);

/** 出勤符号：√ ✓ 是 出勤 正常 Y 1 → present；× ✗ X 否 休 请假 缺勤 0 → absent；其他非空 → invalid。 */
export function normalizeAttendance(value: RawCell): AttendanceKind {
  if (value === null || value === undefined) return "empty";
  if (value instanceof Date) return "invalid";
  const text = String(value).replace(SPACES, " ").trim();
  if (text === "") return "empty";
  const key = text.toLowerCase();
  if (PRESENT_MARKS.has(key)) return "present";
  if (ABSENT_MARKS.has(key)) return "absent";
  return "invalid";
}

/** 错误 rawValue：截断 64 字符；身份证列只返回掩码（不落原文）。空值返回 undefined（不写 rawValue）。 */
export function rawValueForError(columnKey: string | null, value: RawCell): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (columnKey === "idNo") {
    const text = String(value).trim();
    return text === "" ? undefined : maskId(text);
  }
  const text = trimCell(value);
  if (text === "") return undefined;
  return text.length > RAW_VALUE_MAX_LENGTH ? text.slice(0, RAW_VALUE_MAX_LENGTH) : text;
}
