// apps/api/src/modules/timesheet/import/template.ts —— 列定义、别名表、表头识别与映射解析（纯函数，P9）
// 口径见 docs/W3工时导入设计方案.md §5.1 / §5.2；改模板列须同步 scripts/gen-timesheet-template.mjs。
import {
  IMPORT_COLUMN_ERROR,
  IMPORT_COLUMN_MESSAGES,
  type ImportColumnErrorCode,
} from "./import-errors.js";

export const TEMPLATE_VERSION = "v1";
export const HEADER_SCAN_ROWS = 10;
export const HEADER_MIN_SCORE = 2;

/** 单元格原始值形态（read-excel-file 的 Row 元素 + undefined 容错） */
export type RawCell = string | number | boolean | Date | null | undefined;

export const COLUMN_KEYS = ["name", "idNo", "workDate", "hours", "rate", "remark", "attendance"] as const;
export type ColumnKey = (typeof COLUMN_KEYS)[number];

export const REQUIRED_COLUMN_KEYS: readonly ColumnKey[] = ["name", "workDate", "hours"];

export const COLUMN_LABELS: Record<ColumnKey, string> = {
  name: "姓名",
  idNo: "身份证号",
  workDate: "工作日期",
  hours: "工时",
  rate: "单价（元/小时）",
  remark: "备注",
  attendance: "出勤",
};

const RAW_ALIASES: Record<ColumnKey, readonly string[]> = {
  name: ["姓名", "员工姓名", "工人姓名", "名字"],
  idNo: ["身份证号", "身份证", "身份证号码", "证件号", "证件号码"],
  workDate: ["日期", "工作日期", "出勤日期", "考勤日期", "工时日期"],
  hours: ["工时", "小时", "小时数", "工作时长", "出勤工时"],
  rate: ["单价", "时薪", "小时单价", "单价元", "单价（元/小时）", "单价(元/小时)"],
  remark: ["备注", "说明", "备注说明"],
  attendance: ["出勤", "出勤符号", "是否出勤", "考勤"],
};

/** 表头归一化：全角空格 / NBSP → 空格；全角转半角；去括号及括号内单位；去内部空白；小写化。 */
export function normalizeHeaderText(value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw =
    typeof value === "string"
      ? value
      : typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : "";
  return raw
    .replace(/[\u3000\u00a0]/g, " ")
    .replace(/[\uff01-\uff5e]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

const ALIAS_TO_KEY: ReadonlyMap<string, ColumnKey> = new Map(
  COLUMN_KEYS.flatMap((key) => RAW_ALIASES[key].map((alias) => [normalizeHeaderText(alias), key] as const)),
);

/** 0-based 列序号 → Excel 列字母（0 → A，25 → Z，26 → AA）。 */
export function columnLetter(index: number): string {
  if (!Number.isInteger(index) || index < 0) throw new RangeError("INVALID_COLUMN_INDEX");
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** Excel 列字母 → 0-based 列序号；非法字母返回 null。 */
export function columnIndex(letter: string): number | null {
  const s = letter.trim().toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(s)) return null;
  let n = 0;
  for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export interface ColumnRef {
  column: string;
  header: string;
}

export type ColumnMapping = Partial<Record<ColumnKey, ColumnRef>>;

export interface UnmappedColumn {
  column: string;
  header: string;
}

export interface HeaderDetection {
  /** 0-based 行下标 */
  rowIndex: number;
  score: number;
}

export interface MappingDetection {
  mapping: ColumnMapping;
  matchedCount: number;
  unmappedColumns: UnmappedColumn[];
}

export interface ImportColumnError {
  columnKey: string | null;
  code: ImportColumnErrorCode;
  message: string;
}

export interface MappingResolution {
  mapping: ColumnMapping;
  unmappedColumns: UnmappedColumn[];
  missingRequired: ColumnKey[];
  columnErrors: ImportColumnError[];
}

function headerLabel(value: RawCell): string {
  if (value === null || value === undefined || value instanceof Date) return "";
  return String(value).replace(/[\u3000\u00a0]/g, " ").trim();
}

function columnError(columnKey: string | null, code: ImportColumnErrorCode, message?: string): ImportColumnError {
  return { columnKey, code, message: message ?? IMPORT_COLUMN_MESSAGES[code] };
}

function parseColumnKey(raw: string): ColumnKey | undefined {
  return COLUMN_KEYS.find((key) => key === raw);
}

/** 单行表头得分 = 命中别名的单元格数。 */
export function headerScore(row: readonly RawCell[]): number {
  let score = 0;
  for (const cell of row) {
    if (ALIAS_TO_KEY.get(normalizeHeaderText(cell)) !== undefined) score += 1;
  }
  return score;
}

/** 扫描前 10 行，取得分最高且 ≥ 2 的行为表头行（同分取靠前者）；找不到返回 null。 */
export function findHeaderRow(rows: readonly (readonly RawCell[])[]): HeaderDetection | null {
  let best: HeaderDetection | null = null;
  const limit = Math.min(rows.length, HEADER_SCAN_ROWS);
  for (let i = 0; i < limit; i += 1) {
    const row = rows[i];
    if (row === undefined) continue;
    const score = headerScore(row);
    if (score >= HEADER_MIN_SCORE && (best === null || score > best.score)) {
      best = { rowIndex: i, score };
    }
  }
  return best;
}

/** 按别名自动识别列映射；同名列键重复出现时取最左侧，其余列归入未映射。 */
export function detectMapping(headerRow: readonly RawCell[]): MappingDetection {
  const mapping: ColumnMapping = {};
  const unmappedColumns: UnmappedColumn[] = [];
  headerRow.forEach((cell, index) => {
    const header = headerLabel(cell);
    if (header === "") return;
    const key = ALIAS_TO_KEY.get(normalizeHeaderText(cell));
    if (key !== undefined && mapping[key] === undefined) {
      mapping[key] = { column: columnLetter(index), header };
    } else {
      unmappedColumns.push({ column: columnLetter(index), header });
    }
  });
  return { mapping, matchedCount: Object.keys(mapping).length, unmappedColumns };
}

function usedColumns(mapping: ColumnMapping): Set<string> {
  const used = new Set<string>();
  for (const key of COLUMN_KEYS) {
    const ref = mapping[key];
    if (ref !== undefined) used.add(ref.column);
  }
  return used;
}

function applyExplicit(
  headerRow: readonly RawCell[],
  mapping: ColumnMapping,
  explicit: Readonly<Record<string, string>>,
  errors: ImportColumnError[],
): void {
  for (const [rawKey, rawColumn] of Object.entries(explicit)) {
    const key = parseColumnKey(rawKey);
    if (key === undefined) {
      errors.push(columnError(rawKey, IMPORT_COLUMN_ERROR.MAPPING_INVALID, `未知列键：${rawKey}`));
      continue;
    }
    const index = columnIndex(rawColumn);
    const header = index === null || index >= headerRow.length ? "" : headerLabel(headerRow[index] ?? null);
    if (index === null || header === "") {
      errors.push(columnError(key, IMPORT_COLUMN_ERROR.MAPPING_INVALID, `列映射指向不存在的列：${rawColumn}`));
      continue;
    }
    mapping[key] = { column: columnLetter(index), header };
  }
}

function findConflicts(mapping: ColumnMapping, errors: ImportColumnError[]): void {
  const seen = new Map<string, ColumnKey>();
  for (const key of COLUMN_KEYS) {
    const ref = mapping[key];
    if (ref === undefined) continue;
    const first = seen.get(ref.column);
    if (first === undefined) {
      seen.set(ref.column, key);
    } else {
      errors.push(
        columnError(key, IMPORT_COLUMN_ERROR.MAPPING_CONFLICT, `列 ${ref.column} 同时映射给 ${first} 与 ${key}`),
      );
    }
  }
}

/**
 * 解析最终列映射：请求显式 mapping 覆盖自动别名识别；
 * 返回映射、未映射列、缺失必填列与列级错误（调用方据此 422 VALIDATION_FAILED）。
 */
export function resolveMapping(
  headerRow: readonly RawCell[],
  explicit?: Readonly<Record<string, string>>,
): MappingResolution {
  const auto = detectMapping(headerRow);
  const mapping: ColumnMapping = { ...auto.mapping };
  const columnErrors: ImportColumnError[] = [];
  if (explicit !== undefined) applyExplicit(headerRow, mapping, explicit, columnErrors);
  findConflicts(mapping, columnErrors);

  const missingRequired = REQUIRED_COLUMN_KEYS.filter((key) => mapping[key] === undefined);
  for (const key of missingRequired) {
    columnErrors.push(columnError(key, IMPORT_COLUMN_ERROR.COLUMN_MISSING, `缺少必填列：${COLUMN_LABELS[key]}`));
  }

  const used = usedColumns(mapping);
  const unmappedColumns: UnmappedColumn[] = [];
  headerRow.forEach((cell, index) => {
    const header = headerLabel(cell);
    const column = columnLetter(index);
    if (header !== "" && !used.has(column)) unmappedColumns.push({ column, header });
  });
  return { mapping, unmappedColumns, missingRequired, columnErrors };
}
