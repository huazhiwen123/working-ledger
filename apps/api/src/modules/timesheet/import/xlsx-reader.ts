// apps/api/src/modules/timesheet/import/xlsx-reader.ts —— read-excel-file 包装：上传校验 + buffer → 工作表（P9）
// 口径见 docs/W3工时导入设计方案.md §6.1 / §7 / §11 #6：5MB、10,000 行、PK 魔数；不记录日志、不落原始内容。
import readXlsxFile from "read-excel-file/node";
import { AppError } from "@wl/shared";
import type { RawCell } from "./template.js";

export const MAX_XLSX_BYTES = 5 * 1024 * 1024;
export const MAX_XLSX_ROWS = 10_000;

/** 上传文件的结构化形态（不引 @types/multer；FileInterceptor memoryStorage 提供同名三字段）。 */
export interface UploadedXlsx {
  originalname: string;
  buffer: Buffer;
  size: number;
}

export interface XlsxSheet {
  name: string;
  /** 原始单元格二维数组，行号 = 下标 + 1；空单元为 null。 */
  rows: RawCell[][];
}

export interface XlsxWorkbook {
  sheets: XlsxSheet[];
}

export type XlsxRejectReason =
  | "FILE_REQUIRED"
  | "FILE_TYPE_INVALID"
  | "FILE_EMPTY"
  | "FILE_TOO_LARGE"
  | "FILE_MAGIC_INVALID"
  | "TOO_MANY_ROWS"
  | "XLSX_PARSE_FAILED";

const REJECT_MESSAGES: Record<XlsxRejectReason, string> = {
  FILE_REQUIRED: "请选择要导入的 .xlsx 文件",
  FILE_TYPE_INVALID: "仅支持 .xlsx 文件",
  FILE_EMPTY: "文件为空",
  FILE_TOO_LARGE: "文件超过 5MB 上限",
  FILE_MAGIC_INVALID: "文件不是有效的 .xlsx 文件",
  TOO_MANY_ROWS: "工作表总行数超过 10000 行上限",
  XLSX_PARSE_FAILED: "文件解析失败，请确认是有效的 .xlsx 文件",
};

function reject(reason: XlsxRejectReason): AppError {
  return new AppError("VALIDATION_FAILED", 422, { reason, message: REJECT_MESSAGES[reason] });
}

export function isXlsxFileName(name: string): boolean {
  return /\.xlsx$/i.test(name.trim());
}

/** xlsx 本质是 ZIP：首两字节必须是 PK（0x50 0x4B）。 */
export function hasZipMagic(buffer: Buffer): boolean {
  return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
}

/** 上传前置校验：存在、扩展名、非空、大小、魔数；返回校验通过的文件，不通过抛 422 VALIDATION_FAILED。 */
export function validateUploadFile(file: UploadedXlsx | null | undefined): UploadedXlsx {
  if (file === null || file === undefined) throw reject("FILE_REQUIRED");
  if (!isXlsxFileName(file.originalname)) throw reject("FILE_TYPE_INVALID");
  if (!Buffer.isBuffer(file.buffer) || file.buffer.length === 0) throw reject("FILE_EMPTY");
  if (file.size > MAX_XLSX_BYTES || file.buffer.length > MAX_XLSX_BYTES) throw reject("FILE_TOO_LARGE");
  if (!hasZipMagic(file.buffer)) throw reject("FILE_MAGIC_INVALID");
  return file;
}

/** 工作表总行数上限校验（跨全部 sheet 累加，含空行与表头）。 */
export function assertRowLimit(sheets: readonly XlsxSheet[]): void {
  let total = 0;
  for (const sheet of sheets) {
    total += sheet.rows.length;
    if (total > MAX_XLSX_ROWS) throw reject("TOO_MANY_ROWS");
  }
}

async function readSheets(buffer: Buffer): Promise<XlsxSheet[]> {
  try {
    const parsed = await readXlsxFile(buffer);
    return parsed.map((sheet) => ({ name: sheet.sheet, rows: sheet.data }));
  } catch {
    throw reject("XLSX_PARSE_FAILED");
  }
}

/** buffer → { sheets:[{name, rows}] }；空 / 超限 / 非 ZIP / 解析失败均抛 422。 */
export async function parseWorkbook(buffer: Buffer): Promise<XlsxWorkbook> {
  if (buffer.length === 0) throw reject("FILE_EMPTY");
  if (buffer.length > MAX_XLSX_BYTES) throw reject("FILE_TOO_LARGE");
  if (!hasZipMagic(buffer)) throw reject("FILE_MAGIC_INVALID");
  const sheets = await readSheets(buffer);
  if (sheets.length === 0) throw reject("XLSX_PARSE_FAILED");
  assertRowLimit(sheets);
  return { sheets };
}

/** 上传入口：先校验文件再解析。 */
export async function readUploadedWorkbook(file: UploadedXlsx | null | undefined): Promise<XlsxWorkbook> {
  const valid = validateUploadFile(file);
  return parseWorkbook(valid.buffer);
}
