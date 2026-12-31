// apps/api/src/modules/timesheet/import/import-flow.ts —— 导入流程纯函数辅助（不碰 DB；P9）
import { createHash } from "node:crypto";
import { AppError } from "@wl/shared";
import {
  IMPORT_COLUMN_ERROR,
  IMPORT_COLUMN_MESSAGES,
} from "./import-errors.js";
import type { ImportRowError, InputRow, NormalizedImportRow, RowOutcome } from "./row-rules.js";
import {
  findHeaderRow,
  resolveMapping,
  type HeaderDetection,
  type MappingResolution,
  type RawCell,
} from "./template.js";
import type { XlsxSheet } from "./xlsx-reader.js";
import type { PlannedRow } from "./worker-resolve.js";
import type { ImportedRowInput } from "./import.repository.js";

const MAX_FILE_NAME_LENGTH = 200;

/** 默认取第一个工作表；显式 sheet 找不到 → 422 SHEET_NOT_FOUND。 */
export function pickSheet(sheets: readonly XlsxSheet[], name: string | undefined): XlsxSheet {
  if (name === undefined) {
    const first = sheets[0];
    if (first === undefined) {
      throw new AppError("VALIDATION_FAILED", 422, { reason: "XLSX_PARSE_FAILED", message: "文件不包含工作表" });
    }
    return first;
  }
  const found = sheets.find((s) => s.name === name);
  if (found === undefined) {
    throw new AppError("VALIDATION_FAILED", 422, { reason: "SHEET_NOT_FOUND", message: `未找到工作表：${name}` });
  }
  return found;
}

/** 找不到表头行 → 422 columnErrors[HEADER_NOT_FOUND]。 */
export function requireHeader(sheet: XlsxSheet): HeaderDetection {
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

/** 解析并校验列映射：显式覆盖 / 冲突 / 缺必填列任一命中 → 422 columnErrors。 */
export function requireMapping(
  sheet: XlsxSheet,
  headerRowIndex: number,
  explicit?: Readonly<Record<string, string>>,
): MappingResolution {
  const resolution = resolveMapping(sheet.rows[headerRowIndex] ?? [], explicit);
  if (resolution.columnErrors.length > 0) {
    throw new AppError("VALIDATION_FAILED", 422, { columnErrors: resolution.columnErrors });
  }
  return resolution;
}

/** 表头行以下为数据行；row 保持 Excel 原始 1-based 行号。 */
export function toInputRows(rows: readonly (readonly RawCell[])[], headerRowIndex: number): InputRow[] {
  return rows.slice(headerRowIndex + 1).map((cells, i) => ({ row: headerRowIndex + i + 2, cells }));
}

export function collectValid(outcomes: readonly RowOutcome[]): NormalizedImportRow[] {
  const out: NormalizedImportRow[] = [];
  for (const outcome of outcomes) {
    if (outcome.kind === "valid") out.push(outcome.value);
  }
  return out;
}

/** 错误行数按行去重：字段错误与工人匹配错误可能落在同一行。 */
export function countErrorRows(outcomes: readonly RowOutcome[], extraErrors: readonly ImportRowError[]): number {
  const rows = new Set<number>();
  for (const outcome of outcomes) {
    if (outcome.kind === "error") rows.add(outcome.row);
  }
  for (const error of extraErrors) rows.add(error.row);
  return rows.size;
}

export function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

/** 原始文件名只作展示与留痕：去掉路径分隔符、截断 200 字符。 */
export function safeFileName(name: string): string {
  const trimmed = name.trim().replace(/[\\/]/g, "_");
  if (trimmed === "") return "upload.xlsx";
  return trimmed.length > MAX_FILE_NAME_LENGTH ? trimmed.slice(0, MAX_FILE_NAME_LENGTH) : trimmed;
}

export function toImportedRowInput(planned: PlannedRow): ImportedRowInput {
  const { row } = planned;
  return {
    workerId: planned.workerId,
    piiIndex: planned.piiIndex,
    nameMasked: row.nameMasked,
    idLast4: row.idLast4,
    workDate: row.workDate,
    hoursHalfStep: row.hoursHalfStep,
    rateCents: row.rateCents,
    amountCents: row.amountCents,
  };
}
