// apps/api/src/modules/timesheet/import/row-rules.ts —— 忽略行识别、字段校验、重复行与工人键（纯函数，不碰 DB；P9）
// 口径见 docs/W3工时导入设计方案.md §5.3 / D3—D10；工人匹配（WORKER_UNRESOLVED / AMBIGUOUS）在服务层按 workerKey 查库。
import { blindIndex, maskName } from "../../../common/pii.js";
import {
  IMPORT_ROW_ERROR,
  IMPORT_ROW_MESSAGES,
  duplicateRowMessage,
  type ImportRowErrorCode,
} from "./import-errors.js";
import {
  calcAmountCents,
  isInPeriod,
  normalizeAttendance,
  normalizeDate,
  normalizeHours,
  normalizeIdNo,
  normalizeName,
  normalizeRate,
  rawValueForError,
  trimCell,
  type IdNoResult,
} from "./normalize.js";
import { columnIndex, type ColumnKey, type ColumnMapping, type RawCell } from "./template.js";

const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_NAME_LENGTH = 30;
const TOTAL_ROW_PATTERN = /^(合计|总计|小计)/;
const NOTE_ROW_PATTERN = /^(注[:：]?|说明)/;

export interface ImportRowError {
  row: number;
  column: string | null;
  columnKey: string | null;
  code: ImportRowErrorCode;
  message: string;
  rawValue?: string;
}

export interface ImportContext {
  /** YYYY-MM */
  period: string;
  supplierId: string;
  /** 请求默认单价（整数分），行内单价缺省时使用 */
  defaultRateCents: number;
}

export interface InputRow {
  /** Excel 原始行号（1-based，含表头） */
  row: number;
  cells: readonly RawCell[];
}

export interface NormalizedImportRow {
  row: number;
  name: string;
  nameMasked: string;
  idLast4: string | null;
  workerKey: string;
  workDate: string;
  hoursHalfStep: number;
  rateCents: number;
  amountCents: number;
}

export type IgnoreReason = "EMPTY_ROW" | "TOTAL_ROW" | "NOTE_ROW" | "ATTENDANCE_ABSENT";

export type RowOutcome =
  | { row: number; kind: "ignored"; reason: IgnoreReason }
  | { row: number; kind: "valid"; value: NormalizedImportRow }
  | { row: number; kind: "error"; errors: ImportRowError[] };

export interface EvaluateRowsResult {
  outcomes: RowOutcome[];
  totalRows: number;
  ignoredRows: number;
  errorRows: number;
  validRows: number;
  errors: ImportRowError[];
}

interface RowFieldsResult {
  errors: ImportRowError[];
  workerKey: string | null;
  parsedDate: string | null;
  rawDate: RawCell;
  value: NormalizedImportRow | null;
}

export function assertPeriod(period: string): void {
  if (!PERIOD_PATTERN.test(period)) throw new RangeError(`INVALID_PERIOD: ${period}`);
}

export function periodYear(period: string): number {
  assertPeriod(period);
  return Number(period.slice(0, 4));
}

function cellAt(cells: readonly RawCell[], mapping: ColumnMapping, key: ColumnKey): RawCell {
  const ref = mapping[key];
  if (ref === undefined) return null;
  const index = columnIndex(ref.column);
  if (index === null) return null;
  return cells[index] ?? null;
}

function makeError(
  row: number,
  mapping: ColumnMapping,
  key: ColumnKey,
  code: ImportRowErrorCode,
  raw: RawCell,
  message?: string,
): ImportRowError {
  const error: ImportRowError = {
    row,
    column: mapping[key]?.column ?? null,
    columnKey: key,
    code,
    message: message ?? IMPORT_ROW_MESSAGES[code],
  };
  const rawValue = rawValueForError(key, raw);
  if (rawValue !== undefined) error.rawValue = rawValue;
  return error;
}

/** 工人键：有身份证 → 盲索引（供应商 + 后 4 位 + 姓名首字）；无身份证 → 姓名掩码（服务层按 supplier 匹配已建档工人）。 */
export function computeWorkerKey(input: { supplierId: string; name: string; idLast4: string | null }): string {
  if (input.idLast4 !== null) {
    const index = blindIndex({
      supplierId: input.supplierId,
      idLast4: input.idLast4,
      nameFirstChar: input.name.slice(0, 1),
    });
    return `id:${index}`;
  }
  return `name:${maskName(input.name)}`;
}

function nonEmptyCells(cells: readonly RawCell[]): number {
  let count = 0;
  for (const cell of cells) if (trimCell(cell) !== "") count += 1;
  return count;
}

/** 忽略行：全空 / 合计行 / 单列注释行 / 出勤为 ×；忽略行不计错、不入库。 */
export function classifyIgnoredRow(cells: readonly RawCell[], mapping: ColumnMapping): IgnoreReason | null {
  if (nonEmptyCells(cells) === 0) return "EMPTY_ROW";
  const first = trimCell(cells[0] ?? null);
  const nameCell = trimCell(cellAt(cells, mapping, "name"));
  if (TOTAL_ROW_PATTERN.test(first) || TOTAL_ROW_PATTERN.test(nameCell)) return "TOTAL_ROW";
  if (nonEmptyCells(cells) === 1) {
    const only = cells.find((cell) => trimCell(cell) !== "");
    if (NOTE_ROW_PATTERN.test(trimCell(only))) return "NOTE_ROW";
  }
  if (mapping.attendance !== undefined && normalizeAttendance(cellAt(cells, mapping, "attendance")) === "absent") {
    return "ATTENDANCE_ABSENT";
  }
  return null;
}

function evaluateName(rowNo: number, mapping: ColumnMapping, cells: readonly RawCell[], errors: ImportRowError[]): string | null {
  const raw = cellAt(cells, mapping, "name");
  const name = normalizeName(raw);
  if (name === null) {
    errors.push(makeError(rowNo, mapping, "name", IMPORT_ROW_ERROR.NAME_REQUIRED, raw));
    return null;
  }
  if (name.length > MAX_NAME_LENGTH) {
    errors.push(makeError(rowNo, mapping, "name", IMPORT_ROW_ERROR.NAME_TOO_LONG, raw));
  }
  return name;
}

function evaluateIdNo(rowNo: number, mapping: ColumnMapping, cells: readonly RawCell[], errors: ImportRowError[]): IdNoResult {
  const raw = cellAt(cells, mapping, "idNo");
  const result = normalizeIdNo(raw);
  if (!result.ok) errors.push(makeError(rowNo, mapping, "idNo", IMPORT_ROW_ERROR.ID_NO_INVALID, raw));
  return result;
}

function evaluateWorkDate(
  rowNo: number,
  mapping: ColumnMapping,
  cells: readonly RawCell[],
  ctx: ImportContext,
  errors: ImportRowError[],
): { parsedDate: string | null; inPeriodDate: string | null; rawDate: RawCell } {
  const rawDate = cellAt(cells, mapping, "workDate");
  const result = normalizeDate(rawDate, periodYear(ctx.period));
  if (!result.ok) {
    errors.push(makeError(rowNo, mapping, "workDate", IMPORT_ROW_ERROR.DATE_INVALID, rawDate));
    return { parsedDate: null, inPeriodDate: null, rawDate };
  }
  if (!isInPeriod(result.date, ctx.period)) {
    errors.push(makeError(rowNo, mapping, "workDate", IMPORT_ROW_ERROR.DATE_OUT_OF_PERIOD, rawDate));
    return { parsedDate: result.date, inPeriodDate: null, rawDate };
  }
  return { parsedDate: result.date, inPeriodDate: result.date, rawDate };
}

function evaluateHours(rowNo: number, mapping: ColumnMapping, cells: readonly RawCell[], errors: ImportRowError[]): number | null {
  const raw = cellAt(cells, mapping, "hours");
  const result = normalizeHours(raw);
  if (!result.ok) {
    errors.push(makeError(rowNo, mapping, "hours", result.code, raw));
    return null;
  }
  return result.hoursHalfStep;
}

function evaluateRate(rowNo: number, mapping: ColumnMapping, cells: readonly RawCell[], ctx: ImportContext, errors: ImportRowError[]): number | null {
  const raw = cellAt(cells, mapping, "rate");
  const result = normalizeRate(raw);
  if (!result.ok) {
    errors.push(makeError(rowNo, mapping, "rate", IMPORT_ROW_ERROR.RATE_INVALID, raw));
    return null;
  }
  return result.rateCents ?? ctx.defaultRateCents;
}

function evaluateAttendance(rowNo: number, mapping: ColumnMapping, cells: readonly RawCell[], errors: ImportRowError[]): void {
  if (mapping.attendance === undefined) return;
  const raw = cellAt(cells, mapping, "attendance");
  if (normalizeAttendance(raw) === "invalid") {
    errors.push(makeError(rowNo, mapping, "attendance", IMPORT_ROW_ERROR.ATTENDANCE_INVALID, raw));
  }
}

function evaluateRowFields(rowNo: number, cells: readonly RawCell[], mapping: ColumnMapping, ctx: ImportContext): RowFieldsResult {
  const errors: ImportRowError[] = [];
  const name = evaluateName(rowNo, mapping, cells, errors);
  const id = evaluateIdNo(rowNo, mapping, cells, errors);
  const date = evaluateWorkDate(rowNo, mapping, cells, ctx, errors);
  const hoursHalfStep = evaluateHours(rowNo, mapping, cells, errors);
  const rateCents = evaluateRate(rowNo, mapping, cells, ctx, errors);
  evaluateAttendance(rowNo, mapping, cells, errors);

  const idLast4 = id.ok ? id.idLast4 : null;
  const workerKey = name !== null && id.ok ? computeWorkerKey({ supplierId: ctx.supplierId, name, idLast4 }) : null;
  const value: NormalizedImportRow | null =
    errors.length === 0 && name !== null && workerKey !== null && date.inPeriodDate !== null && hoursHalfStep !== null && rateCents !== null
      ? {
          row: rowNo,
          name,
          nameMasked: maskName(name),
          idLast4,
          workerKey,
          workDate: date.inPeriodDate,
          hoursHalfStep,
          rateCents,
          amountCents: calcAmountCents(rateCents, hoursHalfStep),
        }
      : null;
  return { errors, workerKey, parsedDate: date.parsedDate, rawDate: date.rawDate, value };
}

/**
 * 逐行评估（保持原始行序）：忽略行 → 字段校验 → 重复行（工人键 + 日期，首个出现保留，后续报错指向首行）。
 * 任一行有错 → 调用方整批 REJECTED（0 行入库）；重复判定不要求工时/单价合法。
 */
export function evaluateRows(rows: readonly InputRow[], mapping: ColumnMapping, ctx: ImportContext): EvaluateRowsResult {
  assertPeriod(ctx.period);
  const seen = new Map<string, number>();
  const outcomes: RowOutcome[] = [];
  const allErrors: ImportRowError[] = [];
  let ignoredRows = 0;
  let errorRows = 0;
  let validRows = 0;

  for (const input of rows) {
    const reason = classifyIgnoredRow(input.cells, mapping);
    if (reason !== null) {
      outcomes.push({ row: input.row, kind: "ignored", reason });
      ignoredRows += 1;
      continue;
    }
    const fields = evaluateRowFields(input.row, input.cells, mapping, ctx);
    const errors = [...fields.errors];
    if (fields.workerKey !== null && fields.parsedDate !== null) {
      const duplicateKey = `${fields.workerKey}|${fields.parsedDate}`;
      const firstRow = seen.get(duplicateKey);
      if (firstRow === undefined) {
        seen.set(duplicateKey, input.row);
      } else {
        errors.push(makeError(input.row, mapping, "workDate", IMPORT_ROW_ERROR.DUPLICATE_ROW, fields.rawDate, duplicateRowMessage(firstRow)));
      }
    }
    if (errors.length > 0) {
      outcomes.push({ row: input.row, kind: "error", errors });
      allErrors.push(...errors);
      errorRows += 1;
    } else if (fields.value !== null) {
      outcomes.push({ row: input.row, kind: "valid", value: fields.value });
      validRows += 1;
    } else {
      throw new Error("W3_ROW_INVARIANT_VIOLATED");
    }
  }
  return { outcomes, totalRows: rows.length, ignoredRows, errorRows, validRows, errors: allErrors };
}
