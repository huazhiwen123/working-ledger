// apps/api/src/modules/timesheet/import/dto/import.dto.ts —— W3 导入契约（Zod，接口唯一事实源）
// multipart 字段一律字符串；金额只收整数分；改后 `npm run sdk:gen`。
import { z } from "zod";
import type { ImportRowError } from "../row-rules.js";
import type { ColumnMapping, UnmappedColumn } from "../template.js";

const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_RATE_CENTS = 1_000_000;
const MAX_MAPPING_JSON_LENGTH = 2000;
const MAX_SHEET_NAME_LENGTH = 64;

const ImportPeriodDto = z.string().trim().regex(PERIOD_PATTERN, "账期格式须为 YYYY-MM");

/** 单价（整数分）：1—1,000,000；拒绝空串 / 小数 / 非数字。 */
const ImportRateCentsDto = z
  .string()
  .trim()
  .regex(/^\d{1,7}$/, "rateCents 须为整数分")
  .transform((s) => Number(s))
  .pipe(z.number().int().min(1).max(MAX_RATE_CENTS));

const ImportMappingObjectDto = z.record(z.string().min(1).max(32), z.string().min(1).max(8));
export type ImportMappingInput = z.infer<typeof ImportMappingObjectDto>;

function parseMappingJson(text: string, ctx: z.RefinementCtx): ImportMappingInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    ctx.addIssue({ code: "custom", message: "mapping 须为合法 JSON 对象" });
    return {}; // addIssue 已标记失败，返回值不会被采用
  }
  const result = ImportMappingObjectDto.safeParse(parsed);
  if (!result.success) {
    ctx.addIssue({ code: "custom", message: "mapping 须为「列键 → 列字母」对象" });
    return {};
  }
  return result.data;
}

const ImportMappingFieldDto = z.string().trim().max(MAX_MAPPING_JSON_LENGTH).transform(parseMappingJson);

const ImportSheetFieldDto = z.string().trim().min(1).max(MAX_SHEET_NAME_LENGTH);

/** POST /v1/timesheet/imports/preview 表单字段。 */
export const ImportPreviewFormDto = z.object({
  supplierId: z.uuid(),
  period: ImportPeriodDto,
  sheet: ImportSheetFieldDto.optional(),
  mapping: ImportMappingFieldDto.optional(),
});
export type ImportPreviewFormDto = z.infer<typeof ImportPreviewFormDto>;

/** POST /v1/timesheet/imports 表单字段：preview + 默认单价（整数分）。 */
export const ImportSubmitFormDto = ImportPreviewFormDto.extend({
  rateCents: ImportRateCentsDto,
});
export type ImportSubmitFormDto = z.infer<typeof ImportSubmitFormDto>;

export const ImportBatchIdDto = z.object({ batchId: z.uuid() });
export type ImportBatchIdDto = z.infer<typeof ImportBatchIdDto>;

/** 批次结果（成功 / 行级错误 / 幂等命中三处共用）。 */
export interface ImportBatchSummary {
  batchId: string;
  status: "IMPORTED" | "REJECTED";
  period: string;
  supplierId: string;
  totalRows: number;
  importedRows: number;
  ignoredRows: number;
  errorRows: number;
  errors: ImportRowError[];
}

export interface PreviewSheetSummary {
  name: string;
  headerRow: number | null;
  mapping: ColumnMapping;
  matchedCount: number;
}

export interface PreviewSampleRow {
  row: number;
  values: Record<string, string>;
}

export interface ImportPreviewResult {
  sheets: PreviewSheetSummary[];
  selectedSheet: string;
  headerRow: number;
  mapping: ColumnMapping;
  unmappedColumns: UnmappedColumn[];
  missingRequired: string[];
  sampleRows: PreviewSampleRow[];
  totalRows: number;
  ignoredRows: number;
  errorRows: number;
}
