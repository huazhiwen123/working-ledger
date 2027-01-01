// apps/api/src/modules/recon/attendance/attendance-flow.ts —— 考勤导入流程纯函数辅助（不碰 DB）
// 复用 W3 的 AppError 口径：表头 / 映射失败 422 columnErrors，无数据行 422 NO_DATA_ROWS。
import { AppError } from "@wl/shared";
import { IMPORT_COLUMN_ERROR, IMPORT_COLUMN_MESSAGES } from "../../timesheet/import/import-errors.js";
import type { ImportRowError } from "../../timesheet/import/row-rules.js";
import type { RawCell } from "../../timesheet/import/template.js";
import type { PlannedRowOf } from "../../timesheet/import/worker-resolve.js";
import type { XlsxSheet } from "../../timesheet/import/xlsx-reader.js";
import {
  findHeaderRow,
  resolveMapping,
  type AttendanceHeaderDetection,
  type AttendanceMappingResolution,
} from "./attendance-template.js";
import type { AttendanceInputRow, AttendanceRowOutcome, NormalizedAttendanceRow } from "./attendance-rules.js";
import type { AttendanceRowInput } from "./attendance.repository.js";

/** 找不到表头行 → 422 columnErrors[HEADER_NOT_FOUND]。 */
export function requireAttendanceHeader(sheet: XlsxSheet): AttendanceHeaderDetection {
  const header = findHeaderRow(sheet.rows);
  if (header === null) {
    throw new AppError("VALIDATION_FAILED", 422, {
      columnErrors: [
        {
          columnKey: null,
          code: IMPORT_COLUMN_ERROR.HEADER_NOT_FOUND,
          message: IMPORT_COLUMN_MESSAGES.HEADER_NOT_FOUND,
        },
      ],
    });
  }
  return header;
}

export function requireAttendanceMapping(
  sheet: XlsxSheet,
  headerRowIndex: number,
  explicit?: Readonly<Record<string, string>>,
): AttendanceMappingResolution {
  const resolution = resolveMapping(sheet.rows[headerRowIndex] ?? [], explicit);
  if (resolution.columnErrors.length > 0) {
    throw new AppError("VALIDATION_FAILED", 422, { columnErrors: resolution.columnErrors });
  }
  return resolution;
}

/** 表头行以下为数据行；row 保持 Excel 原始 1-based 行号。 */
export function toAttendanceInputRows(
  rows: readonly (readonly RawCell[])[],
  headerRowIndex: number,
): AttendanceInputRow[] {
  return rows.slice(headerRowIndex + 1).map((cells, i) => ({
    row: headerRowIndex + i + 2,
    cells,
  }));
}

export function collectValidAttendance(outcomes: readonly AttendanceRowOutcome[]): NormalizedAttendanceRow[] {
  const out: NormalizedAttendanceRow[] = [];
  for (const outcome of outcomes) {
    if (outcome.kind === "valid") out.push(outcome.value);
  }
  return out;
}

/** 错误行数按行去重：字段错误与工人匹配错误可能落在同一行。 */
export function countAttendanceErrorRows(
  outcomes: readonly AttendanceRowOutcome[],
  extraErrors: readonly ImportRowError[],
): number {
  const rows = new Set<number>();
  for (const outcome of outcomes) {
    if (outcome.kind === "error") rows.add(outcome.row);
  }
  for (const error of extraErrors) rows.add(error.row);
  return rows.size;
}

export function noAttendanceDataRows(): AppError {
  return new AppError("VALIDATION_FAILED", 422, { reason: "NO_DATA_ROWS", message: "未找到可导入的数据行" });
}

export function toAttendanceRowInput(
  planned: PlannedRowOf<NormalizedAttendanceRow>,
): AttendanceRowInput {
  const { row } = planned;
  return {
    workerId: planned.workerId,
    piiIndex: planned.piiIndex,
    nameMasked: row.nameMasked,
    idLast4: row.idLast4,
    workDate: row.workDate,
    shiftCode: row.shiftCode,
    hoursHalfStep: row.hoursHalfStep,
  };
}
