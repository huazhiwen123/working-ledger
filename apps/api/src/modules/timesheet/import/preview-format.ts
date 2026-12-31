// apps/api/src/modules/timesheet/import/preview-format.ts —— 预览用：工作表概览与样本行展示值（纯函数，P9）
// 口径见 docs/W3工时导入设计方案.md §6.1：样本行中的身份证号只给掩码，绝不返回原文。
import { classifyIgnoredRow, periodYear, type InputRow } from "./row-rules.js";
import {
  normalizeDate,
  normalizeHours,
  normalizeIdNo,
  normalizeName,
  normalizeRate,
  rawValueForError,
  trimCell,
} from "./normalize.js";
import {
  COLUMN_KEYS,
  columnIndex,
  detectMapping,
  findHeaderRow,
  type ColumnKey,
  type ColumnMapping,
  type RawCell,
} from "./template.js";
import type { XlsxSheet } from "./xlsx-reader.js";
import type { PreviewSampleRow, PreviewSheetSummary } from "./dto/import.dto.js";

export const SAMPLE_ROW_LIMIT = 5;

/** 工作表概览：表头行号（1-based，找不到为 null）与自动识别的列映射。 */
export function describeSheet(sheet: XlsxSheet): PreviewSheetSummary {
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

export function formatHoursHalfStep(halfSteps: number): string {
  return halfSteps % 2 === 0 ? String(halfSteps / 2) : `${String(Math.floor(halfSteps / 2))}.5`;
}

/** 整数分 → 展示用元（去掉无意义的小数位：2200 → "22"，2250 → "22.5"，2205 → "22.05"）。 */
export function formatCents(cents: number): string {
  const yuan = Math.floor(cents / 100);
  const frac = cents % 100;
  if (frac === 0) return String(yuan);
  const fracText = frac % 10 === 0 ? String(frac / 10) : String(frac).padStart(2, "0");
  return `${String(yuan)}.${fracText}`;
}

function idNoText(raw: RawCell): string {
  const parsed = normalizeIdNo(raw);
  if (parsed.ok) return parsed.masked ?? "";
  return rawValueForError("idNo", raw) ?? "";
}

function displayValue(key: ColumnKey, raw: RawCell, year: number): string {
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
    case "rate": {
      const parsed = normalizeRate(raw);
      if (!parsed.ok) return trimCell(raw);
      return parsed.rateCents === null ? "" : formatCents(parsed.rateCents);
    }
    default:
      return trimCell(raw);
  }
}

/** 取前 limit 个非忽略数据行，按已映射列给归一化展示值（空值省略）。 */
export function buildSampleRows(
  rows: readonly InputRow[],
  mapping: ColumnMapping,
  period: string,
  limit = SAMPLE_ROW_LIMIT,
): PreviewSampleRow[] {
  const year = periodYear(period);
  const out: PreviewSampleRow[] = [];
  for (const input of rows) {
    if (out.length >= limit) break;
    if (classifyIgnoredRow(input.cells, mapping) !== null) continue;
    const values: Record<string, string> = {};
    for (const key of COLUMN_KEYS) {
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
