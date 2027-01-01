// apps/api/src/modules/recon/attendance/attendance-preview.ts —— 考勤预览用：工作表概览与样本行展示值（纯函数）
// 样本行中的身份证号只给掩码，绝不返回原文；工时展示复用 W3 formatHoursHalfStep。
import {
  normalizeDate,
  normalizeHours,
  normalizeIdNo,
  normalizeName,
  rawValueForError,
  trimCell,
} from "../../timesheet/import/normalize.js";
import { formatHoursHalfStep } from "../../timesheet/import/preview-format.js";
import type { PreviewSampleRow } from "../../timesheet/import/dto/import.dto.js";
import type { AttendanceSheetSummary } from "./dto/attendance.dto.js";
import type { XlsxSheet } from "../../timesheet/import/xlsx-reader.js";
import type { RawCell } from "../../timesheet/import/template.js";
import { classifyIgnoredRow, type AttendanceInputRow } from "./attendance-rules.js";
import {
  ATTENDANCE_COLUMN_KEYS,
  columnIndex,
  detectMapping,
  findHeaderRow,
  type AttendanceColumnKey,
  type AttendanceColumnMapping,
} from "./attendance-template.js";

export const SAMPLE_ROW_LIMIT = 5;

/** 工作表概览：表头行号（1-based，找不到为 null）与自动识别的列映射。 */
export function describeSheet(sheet: XlsxSheet): AttendanceSheetSummary {
  const header = findHeaderRow(sheet.rows);
  if (header === null) return { name: sheet.name, headerRow: null, mapping: {}, matchedCount: 0 };
  const detected = detectMapping(sheet.rows[header.rowIndex] ?? []);
  return {
    name: sheet.name,
    headerRow: header.rowIndex + 1,
    mapping: detected.mapping,
    matchedCount: detected.matchedCount,
  };
}

function idNoText(raw: RawCell): string {
  const parsed = normalizeIdNo(raw);
  if (parsed.ok) return parsed.masked ?? "";
  return rawValueForError("idNo", raw) ?? "";
}

function displayValue(key: AttendanceColumnKey, raw: RawCell, year: number): string {
  switch (key) {
    case "name":
      return normalizeName(raw) ?? trimCell(raw);
    case "idNo":
      return idNoText(raw);
    case "workDate": {
      const parsed = normalizeDate(raw, year);
      return parsed.ok ? parsed.date : trimCell(raw);
    }
    case "hours": {
      const parsed = normalizeHours(raw);
      return parsed.ok ? formatHoursHalfStep(parsed.hoursHalfStep) : trimCell(raw);
    }
    default:
      return trimCell(raw);
  }
}

/** 取前 limit 个非忽略数据行，按已映射列给归一化展示值（空值省略）。 */
export function buildSampleRows(
  rows: readonly AttendanceInputRow[],
  mapping: AttendanceColumnMapping,
  period: string,
  limit = SAMPLE_ROW_LIMIT,
): PreviewSampleRow[] {
  const year = Number(period.slice(0, 4));
  const out: PreviewSampleRow[] = [];
  for (const input of rows) {
    if (out.length >= limit) break;
    if (classifyIgnoredRow(input.cells, mapping) !== null) continue;
    const values: Record<string, string> = {};
    for (const key of ATTENDANCE_COLUMN_KEYS) {
      const ref = mapping[key];
      if (ref === undefined) continue;
      const index = columnIndex(ref.column);
      const raw = index === null ? null : (input.cells[index] ?? null);
      const text = displayValue(key, raw, year);
      if (text !== "") values[key] = text;
    }
    out.push({ row: input.row, values });
  }
  return out;
}
