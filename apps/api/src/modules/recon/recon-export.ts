// apps/api/src/modules/recon/recon-export.ts —— 差异表导出（§8.1）：12 列定义 + RFC 4180 CSV + 金额/工时格式化
// 纯函数，不碰 DB；CSV 与 PDF 明细共用 RECON_EXPORT_COLUMNS 与 reconRowToCells，保证口径一致。
import { Money } from "@wl/shared";
import type { ReconDiffRow } from "./dto/recon.dto.js";
import { formatHoursHalfStep } from "../timesheet/import/preview-format.js";

export const MAX_EXPORT_ROWS = 5000;

export type ReconExportKey =
  | "diffId"
  | "rule"
  | "supplierName"
  | "period"
  | "workerMasked"
  | "idLast4"
  | "workDate"
  | "declaredHours"
  | "attendanceHours"
  | "declaredAmount"
  | "deltaAmount"
  | "status";

export interface ReconExportColumn {
  key: ReconExportKey;
  header: string;
}

/** §8.1 12 列（顺序即 CSV 列序与 PDF 明细列序）。 */
export const RECON_EXPORT_COLUMNS: readonly ReconExportColumn[] = [
  { key: "diffId", header: "差异编号" },
  { key: "rule", header: "规则" },
  { key: "supplierName", header: "供应商" },
  { key: "period", header: "账期" },
  { key: "workerMasked", header: "工人" },
  { key: "idLast4", header: "证件后 4 位" },
  { key: "workDate", header: "工作日期" },
  { key: "declaredHours", header: "申报工时（小时）" },
  { key: "attendanceHours", header: "考勤工时（小时）" },
  { key: "declaredAmount", header: "申报金额（元）" },
  { key: "deltaAmount", header: "差异金额（元）" },
  { key: "status", header: "状态" },
];

/** 半时步长 → 小时文本（16 → "8"、15 → "7.5"）；null → 空串。 */
export function formatHoursCell(halfSteps: number | null): string {
  return halfSteps === null ? "" : formatHoursHalfStep(halfSteps);
}

/** 整数分 → 元文本：固定 2 位小数、无千分位（CSV 数值可解析，如 987654 → "9876.54"）；null → 空串。 */
export function formatYuanFixed(cents: number | null): string {
  if (cents === null) return "";
  return Money.fromCents(BigInt(cents)).format(false).replaceAll(",", "");
}

/** RFC 4180：含逗号/引号/换行的字段加双引号，字段内引号翻倍。 */
export function csvEscape(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** 一行差异 → 12 个单元格文本（与 RECON_EXPORT_COLUMNS 一一对应）。 */
export function reconRowToCells(row: ReconDiffRow): string[] {
  const cells: Record<ReconExportKey, string> = {
    diffId: row.diffId,
    rule: `${row.ruleCode} ${row.ruleName}`,
    supplierName: row.supplierName,
    period: row.period,
    workerMasked: row.workerMasked,
    idLast4: row.idLast4,
    workDate: row.workDate,
    declaredHours: formatHoursCell(row.declaredHalfSteps),
    attendanceHours: formatHoursCell(row.attendanceHalfSteps),
    declaredAmount: formatYuanFixed(row.declaredAmountCents),
    deltaAmount: formatYuanFixed(row.amountDeltaCents),
    status: row.status,
  };
  return RECON_EXPORT_COLUMNS.map((col) => cells[col.key]);
}

/** 生成 CSV：UTF-8 BOM + 表头 1 行 + 数据 N 行，CRLF 行结束（RFC 4180）。 */
export function buildReconCsv(rows: readonly ReconDiffRow[]): string {
  const lines: string[] = [RECON_EXPORT_COLUMNS.map((col) => csvEscape(col.header)).join(",")];
  for (const row of rows) lines.push(reconRowToCells(row).map(csvEscape).join(","));
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
