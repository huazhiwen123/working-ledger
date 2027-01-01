// apps/api/src/modules/recon/attendance/attendance-rules.ts —— 考勤行校验、忽略行与重复行识别（纯函数，不碰 DB）
// 口径见 docs/W4差异比对设计方案.md D9：姓名 / 身份证号 / 工作日期 / 班次 / 工时；同工人同日唯一。
// 复用 W3 normalize / computeWorkerKey / 错误码表；工人归属在服务层按 workerKey 查库。
import { maskName } from "../../../common/pii.js";
import {
  IMPORT_ROW_ERROR,
  IMPORT_ROW_MESSAGES,
  duplicateRowMessage,
  type ImportRowErrorCode,
} from "../../timesheet/import/import-errors.js";
import {
  isInPeriod,
  normalizeDate,
  normalizeHours,
  normalizeIdNo,
  normalizeName,
  rawValueForError,
  trimCell,
} from "../../timesheet/import/normalize.js";
import { computeWorkerKey, type ImportRowError } from "../../timesheet/import/row-rules.js";
import type { RawCell } from "../../timesheet/import/template.js";
import { columnIndex, type AttendanceColumnKey, type AttendanceColumnMapping } from "./attendance-template.js";

const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_NAME_LENGTH = 30;
const MAX_SHIFT_LENGTH = 16;
const TOTAL_ROW_PATTERN = /^(合计|总计|小计)/;
const NOTE_ROW_PATTERN = /^(注[:：]?|说明)/;

export interface AttendanceInputRow {
  /** Excel 原始行号（1-based，含表头） */
  row: number;
  cells: readonly RawCell[];
}

export interface NormalizedAttendanceRow {
  row: number;
  name: string;
  nameMasked: string;
  idLast4: string | null;
  workerKey: string;
  workDate: string;
  shiftCode: string;
  hoursHalfStep: number;
}

export type AttendanceIgnoreReason = "EMPTY_ROW" | "TOTAL_ROW" | "NOTE_ROW";

export type AttendanceRowOutcome =
  | { row: number; kind: "ignored"; reason: AttendanceIgnoreReason }
  | { row: number; kind: "valid"; value: NormalizedAttendanceRow }
  | { row: number; kind: "error"; errors: ImportRowError[] };

export interface AttendanceEvaluateResult {
  outcomes: AttendanceRowOutcome[];
  totalRows: number;
  ignoredRows: number;
  errorRows: number;
  validRows: number;
  errors: ImportRowError[];
}

export interface AttendanceEvalContext {
  /** YYYY-MM */
  period: string;
  supplierId: string;
}

function assertPeriod(period: string): void {
  if (!PERIOD_PATTERN.test(period)) throw new RangeError(`INVALID_PERIOD: ${period}`);
}

function cellAt(cells: readonly RawCell[], mapping: AttendanceColumnMapping, key: AttendanceColumnKey): RawCell {
  const ref = mapping[key];
  if (ref === undefined) return null;
  const index = columnIndex(ref.column);
  if (index === null) return null;
  return cells[index] ?? null;
}

function makeError(
  row: number,
  mapping: AttendanceColumnMapping,
  key: AttendanceColumnKey,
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


function nonEmptyCells(cells: readonly RawCell[]): number {
  let count = 0;
  for (const cell of cells) if (trimCell(cell) !== "") count += 1;
  return count;
}

/** 忽略行：全空 / 合计行 / 单列注释行；忽略行不计错、不入库。 */
export function classifyIgnoredRow(cells: readonly RawCell[], mapping: AttendanceColumnMapping): AttendanceIgnoreReason | null {
  if (nonEmptyCells(cells) === 0) return "EMPTY_ROW";
  const first = trimCell(cells[0] ?? null);
  const nameCell = trimCell(cellAt(cells, mapping, "name"));
  if (TOTAL_ROW_PATTERN.test(first) || TOTAL_ROW_PATTERN.test(nameCell)) return "TOTAL_ROW";
  if (nonEmptyCells(cells) === 1) {
    const only = cells.find((cell) => trimCell(cell) !== "");
    if (NOTE_ROW_PATTERN.test(trimCell(only))) return "NOTE_ROW";
  }
  return null;
}

interface AttendanceFieldsResult {
  errors: ImportRowError[];
  workerKey: string | null;
  parsedDate: string | null;
  rawDate: RawCell;
  value: NormalizedAttendanceRow | null;
}

function evaluateName(rowNo: number, mapping: AttendanceColumnMapping, cells: readonly RawCell[], errors: ImportRowError[]): string | null {
  const raw = cellAt(cells, mapping, "name");
  const name = normalizeName(raw);
  if (name === null) {
    errors.push(makeError(rowNo, mapping, "name", IMPORT_ROW_ERROR.NAME_REQUIRED, raw));
    return null;
  }
  if (name.length > MAX_NAME_LENGTH) errors.push(makeError(rowNo, mapping, "name", IMPORT_ROW_ERROR.NAME_TOO_LONG, raw));
  return name;
}

function evaluateIdNo(rowNo: number, mapping: AttendanceColumnMapping, cells: readonly RawCell[], errors: ImportRowError[]) {
  const raw = cellAt(cells, mapping, "idNo");
  const result = normalizeIdNo(raw);
  if (!result.ok) errors.push(makeError(rowNo, mapping, "idNo", IMPORT_ROW_ERROR.ID_NO_INVALID, raw));
  return result;
}

function evaluateWorkDate(
  rowNo: number,
  mapping: AttendanceColumnMapping,
  cells: readonly RawCell[],
  period: string,
  errors: ImportRowError[],
): { parsedDate: string | null; inPeriodDate: string | null; rawDate: RawCell } {
  const rawDate = cellAt(cells, mapping, "workDate");
  const result = normalizeDate(rawDate, Number(period.slice(0, 4)));
  if (!result.ok) {
    errors.push(makeError(rowNo, mapping, "workDate", IMPORT_ROW_ERROR.DATE_INVALID, rawDate));
    return { parsedDate: null, inPeriodDate: null, rawDate };
  }
  if (!isInPeriod(result.date, period)) {
    errors.push(makeError(rowNo, mapping, "workDate", IMPORT_ROW_ERROR.DATE_OUT_OF_PERIOD, rawDate));
    return { parsedDate: result.date, inPeriodDate: null, rawDate };
  }
  return { parsedDate: result.date, inPeriodDate: result.date, rawDate };
}

function evaluateShift(rowNo: number, mapping: AttendanceColumnMapping, cells: readonly RawCell[], errors: ImportRowError[]): string | null {
  const raw = cellAt(cells, mapping, "shift");
  const shift = trimCell(raw);
  if (shift === "") {
    errors.push(makeError(rowNo, mapping, "shift", IMPORT_ROW_ERROR.SHIFT_REQUIRED, raw));
    return null;
  }
  if (shift.length > MAX_SHIFT_LENGTH) errors.push(makeError(rowNo, mapping, "shift", IMPORT_ROW_ERROR.SHIFT_TOO_LONG, raw));
  return shift;
}

function evaluateHours(rowNo: number, mapping: AttendanceColumnMapping, cells: readonly RawCell[], errors: ImportRowError[]): number | null {
  const raw = cellAt(cells, mapping, "hours");
  const result = normalizeHours(raw);
  if (!result.ok) {
    errors.push(makeError(rowNo, mapping, "hours", result.code, raw));
    return null;
  }
  return result.hoursHalfStep;
}

function evaluateRowFields(
  rowNo: number,
  cells: readonly RawCell[],
  mapping: AttendanceColumnMapping,
  ctx: AttendanceEvalContext,
): AttendanceFieldsResult {
  const errors: ImportRowError[] = [];
  const name = evaluateName(rowNo, mapping, cells, errors);
  const id = evaluateIdNo(rowNo, mapping, cells, errors);
  const date = evaluateWorkDate(rowNo, mapping, cells, ctx.period, errors);
  const shift = evaluateShift(rowNo, mapping, cells, errors);
  const hoursHalfStep = evaluateHours(rowNo, mapping, cells, errors);

  const idLast4 = id.ok ? id.idLast4 : null;
  const workerKey = name !== null && id.ok ? computeWorkerKey({ supplierId: ctx.supplierId, name, idLast4 }) : null;
  const workDate = date.inPeriodDate;
  const ready = errors.length === 0 && name !== null && workerKey !== null && workDate !== null;
  const value: NormalizedAttendanceRow | null =
    ready && shift !== null && hoursHalfStep !== null
      ? {
          row: rowNo,
          name,
          nameMasked: maskName(name),
          idLast4,
          workerKey,
          workDate,
          shiftCode: shift,
          hoursHalfStep,
        }
      : null;
  return { errors, workerKey, parsedDate: date.parsedDate, rawDate: date.rawDate, value };
}

function duplicateCheck(
  input: AttendanceInputRow,
  fields: AttendanceFieldsResult,
  mapping: AttendanceColumnMapping,
  seen: Map<string, number>,
  errors: ImportRowError[],
): void {
  if (fields.workerKey === null || fields.parsedDate === null) return;
  const key = `${fields.workerKey}|${fields.parsedDate}`;
  const firstRow = seen.get(key);
  if (firstRow === undefined) {
    seen.set(key, input.row);
  } else {
    errors.push(
      makeError(input.row, mapping, "workDate", IMPORT_ROW_ERROR.DUPLICATE_ROW, fields.rawDate, duplicateRowMessage(firstRow)),
    );
  }
}

/** 逐行评估（保持原始行序）：忽略行 → 字段校验 → 重复行（工人键 + 日期，首个保留、后续报错指向首行）。 */
export function evaluateAttendanceRows(
  rows: readonly AttendanceInputRow[],
  mapping: AttendanceColumnMapping,
  ctx: AttendanceEvalContext,
): AttendanceEvaluateResult {
  assertPeriod(ctx.period);
  const seen = new Map<string, number>();
  const outcomes: AttendanceRowOutcome[] = [];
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
    duplicateCheck(input, fields, mapping, seen, errors);
    if (errors.length > 0) {
      outcomes.push({ row: input.row, kind: "error", errors });
      allErrors.push(...errors);
      errorRows += 1;
    } else if (fields.value !== null) {
      outcomes.push({ row: input.row, kind: "valid", value: fields.value });
      validRows += 1;
    } else {
      throw new Error("W4_ATTENDANCE_ROW_INVARIANT_VIOLATED");
    }
  }
  return { outcomes, totalRows: rows.length, ignoredRows, errorRows, validRows, errors: allErrors };
}
