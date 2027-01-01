// apps/api/src/modules/recon/attendance/dto/attendance.dto.ts —— W4 D9 考勤导入契约（Zod，接口唯一事实源）
// 口径见 docs/W4差异比对设计方案.md §6 路由表：multipart 字段同 W3（file、supplierId、period、sheet?、mapping?），无单价。
import { ImportPreviewFormDto, type PreviewSampleRow } from "../../../timesheet/import/dto/import.dto.js";
import type { AttendanceColumnMapping, AttendanceUnmappedColumn } from "../attendance-template.js";

/** POST /v1/recon/attendance/preview 与 POST /v1/recon/attendance/imports 表单字段。 */
export const AttendanceImportFormDto = ImportPreviewFormDto;
export type AttendanceImportFormDto = ImportPreviewFormDto;

export interface AttendanceSheetSummary {
  name: string;
  headerRow: number | null;
  mapping: AttendanceColumnMapping;
  matchedCount: number;
}

/** 预览结果：字段同 W3 ImportPreviewResult，列键为考勤列（name/idNo/workDate/shift/hours）。 */
export interface AttendancePreviewResult {
  sheets: AttendanceSheetSummary[];
  selectedSheet: string;
  headerRow: number;
  mapping: AttendanceColumnMapping;
  unmappedColumns: AttendanceUnmappedColumn[];
  missingRequired: string[];
  sampleRows: PreviewSampleRow[];
  totalRows: number;
  ignoredRows: number;
  errorRows: number;
}
