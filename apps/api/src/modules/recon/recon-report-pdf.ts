// apps/api/src/modules/recon/recon-report-pdf.ts —— PDF 报告（§8.2）：封面 + 汇总 + 规则统计 + 差异明细 + 每页水印
// pdfkit + Noto Sans SC（GB2312 预子集，apps/api/resources/fonts/）；缺字由 recon-font.ts 替换为 "?"。
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import { Money } from "@wl/shared";
import type { ReconDiffRow, ReconSummary } from "./dto/recon.dto.js";
import { RECON_EXPORT_COLUMNS, reconRowToCells } from "./recon-export.js";
import { fontCodepoints, sanitizePdfText } from "./recon-font.js";

export const PDF_DETAIL_LIMIT = 200;
export const DETAIL_ROWS_PER_PAGE = 40;

const FONT_REGULAR = fileURLToPath(new URL("../../../resources/fonts/NotoSansSC-Regular.ttf", import.meta.url));
const FONT_BOLD = fileURLToPath(new URL("../../../resources/fonts/NotoSansSC-Bold.ttf", import.meta.url));

const PAGE_MARGIN = 36;
const PORTRAIT_W = 595.28;
const PORTRAIT_H = 841.89;
const LANDSCAPE_W = 841.89;
const LANDSCAPE_H = 595.28;
const COLUMN_WIDTHS = [136, 76, 96, 34, 34, 40, 50, 58, 58, 60, 60, 44] as const;
const DETAIL_TABLE_WIDTH = COLUMN_WIDTHS.reduce((sum, w) => sum + w, 0);
const TABLE_FONT_SIZE = 6.5;
const ROW_HEIGHT = 12;

export interface ReconReportPdfInput {
  tenantName: string;
  supplierName: string;
  summary: ReconSummary;
  diffs: readonly ReconDiffRow[];
  exportedBy: string;
  exportedAt: Date;
  exportId: string;
}

interface RenderCtx {
  doc: PDFKit.PDFDocument;
  supported: ReadonlySet<number>;
  watermark: string;
  pageSizes: Array<{ width: number; height: number }>;
}

type DatePart = "year" | "month" | "day" | "hour" | "minute" | "second";

export function shortId(id: string): string {
  return id.slice(0, 8);
}

/** 北京时间 YYYY-MM-DD HH:mm:ss（与服务器时区无关）。 */
export function formatDateTimeBeijing(date: Date): string {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: DatePart): string => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

/** 每页水印文本：导出人 / 导出时间 / 批次短码 / 导出流水短码（D10）。 */
export function buildWatermarkText(input: {
  userId: string;
  exportedAt: Date;
  runId: string;
  exportId: string;
}): string {
  const time = formatDateTimeBeijing(input.exportedAt);
  return `导出人 ${input.userId} / 导出时间 ${time} / 批次 ${shortId(input.runId)} / 导出流水 ${shortId(input.exportId)}`;
}

function moneyText(cents: number): string {
  return Money.fromCents(BigInt(cents)).format(true);
}

function clean(ctx: RenderCtx, text: string): string {
  return sanitizePdfText(text, ctx.supported);
}

function addPage(ctx: RenderCtx, layout: "portrait" | "landscape"): void {
  // addPage 不继承构造参数的 margin，须显式传 margins；底部留 24pt 给页脚（避免 text 触发自动分页）
  ctx.doc.addPage({
    size: "A4",
    layout,
    margins: { top: PAGE_MARGIN, bottom: 24, left: PAGE_MARGIN, right: PAGE_MARGIN },
  });
  const width = layout === "landscape" ? LANDSCAPE_W : PORTRAIT_W;
  const height = layout === "landscape" ? LANDSCAPE_H : PORTRAIT_H;
  ctx.pageSizes.push({ width, height });
  drawWatermark(ctx, width, height);
}

function drawWatermark(ctx: RenderCtx, width: number, height: number): void {
  const { doc } = ctx;
  doc.save();
  doc.rotate(-30, { origin: [width / 2, height / 2] });
  doc.font("cjk").fontSize(width > 700 ? 22 : 18).fillColor("#888888").opacity(0.12);
  doc.text(clean(ctx, ctx.watermark), 40, height / 2 - 12, {
    width: width - 80,
    align: "center",
    lineBreak: false,
  });
  doc.restore();
  doc.fillColor("#111111").opacity(1);
}

function drawCover(ctx: RenderCtx, input: ReconReportPdfInput): void {
  const { doc } = ctx;
  const x = PAGE_MARGIN;
  doc.font("cjk-bold").fontSize(28).fillColor("#111111").text(clean(ctx, "工时差异报告"), x, 100);
  doc.font("cjk").fontSize(12).fillColor("#555555").text(clean(ctx, "考勤与工时申报差异比对"), x, 142);
  const rows: Array<[string, string]> = [
    ["租户", input.tenantName],
    ["供应商", input.supplierName],
    ["账期", input.summary.period],
    ["比对批次", input.summary.runId],
    ["生成时间", `${formatDateTimeBeijing(input.exportedAt)}（北京时间）`],
  ];
  let y = 210;
  for (const [label, value] of rows) {
    doc.font("cjk-bold").fontSize(10).fillColor("#333333").text(clean(ctx, label), x, y, { lineBreak: false });
    doc.font("cjk").fontSize(10).fillColor("#111111").text(clean(ctx, value), x + 80, y, {
      width: PORTRAIT_W - PAGE_MARGIN * 2 - 80,
      lineBreak: false,
      ellipsis: true,
    });
    y += 22;
  }
  doc.font("cjk").fontSize(8).fillColor("#777777").text(clean(ctx, `导出流水 ${input.exportId}`), x, y + 8, {
    width: PORTRAIT_W - PAGE_MARGIN * 2,
    lineBreak: false,
  });
}

function drawSummary(ctx: RenderCtx, summary: ReconSummary): void {
  const { doc } = ctx;
  let y = 380;
  doc.font("cjk-bold").fontSize(13).fillColor("#111111").text(clean(ctx, "一、汇总"), PAGE_MARGIN, y);
  y += 24;
  const rows: Array<[string, string]> = [
    ["申报金额合计", moneyText(summary.declaredTotalCents)],
    ["考勤基准合计", moneyText(summary.attendanceBaseTotalCents)],
    ["差异净额", moneyText(summary.deltaNetCents)],
    ["差异条数", String(summary.diffCount)],
    ["守恒校验", summary.balanced ? "通过（申报金额合计 - 考勤基准合计 = 差异净额）" : "未通过"],
  ];
  for (const [label, value] of rows) {
    const strong = label === "差异净额";
    doc.font("cjk").fontSize(10).fillColor("#333333").text(clean(ctx, label), PAGE_MARGIN, y, { lineBreak: false });
    doc.font(strong ? "cjk-bold" : "cjk").fontSize(10).fillColor("#111111").text(clean(ctx, value), PAGE_MARGIN + 110, y, {
      width: 400,
      lineBreak: false,
    });
    y += 20;
  }
}

const RULE_COLS: ReadonlyArray<readonly [string, number, number]> = [
  ["规则", 0, 70],
  ["名称", 70, 150],
  ["类型", 220, 80],
  ["命中条数", 300, 90],
  ["差异金额", 390, 160],
];

function drawRuleStats(ctx: RenderCtx, summary: ReconSummary): void {
  const { doc } = ctx;
  let y = 520;
  doc.font("cjk-bold").fontSize(13).fillColor("#111111").text(clean(ctx, "二、按规则统计"), PAGE_MARGIN, y);
  y += 26;
  doc.font("cjk-bold").fontSize(9).fillColor("#333333");
  for (const [title, dx, width] of RULE_COLS) {
    doc.text(clean(ctx, title), PAGE_MARGIN + dx, y, { width: width - 4, lineBreak: false });
  }
  y += 16;
  doc.moveTo(PAGE_MARGIN, y - 4).lineTo(PORTRAIT_W - PAGE_MARGIN, y - 4).lineWidth(0.5).strokeColor("#999999").stroke();
  for (const stat of summary.byRule) {
    const cells = [
      stat.ruleCode,
      stat.name,
      stat.type === "AMOUNT" ? "金额类" : "提示类",
      String(stat.count),
      moneyText(stat.deltaCents),
    ];
    doc.font("cjk").fontSize(9).fillColor("#111111");
    cells.forEach((cell, i) => {
      const col = RULE_COLS[i];
      if (col !== undefined) {
        doc.text(clean(ctx, cell), PAGE_MARGIN + col[1], y, { width: col[2] - 4, lineBreak: false });
      }
    });
    y += 16;
  }
}

function drawDetailHeader(ctx: RenderCtx, y: number): void {
  const { doc } = ctx;
  doc.font("cjk-bold").fontSize(TABLE_FONT_SIZE).fillColor("#333333");
  let x = PAGE_MARGIN;
  RECON_EXPORT_COLUMNS.forEach((col, i) => {
    const width = COLUMN_WIDTHS[i] ?? 0;
    doc.text(clean(ctx, col.header), x, y, { width: width - 3, lineBreak: false, ellipsis: true });
    x += width;
  });
  doc
    .moveTo(PAGE_MARGIN, y + 10)
    .lineTo(PAGE_MARGIN + DETAIL_TABLE_WIDTH, y + 10)
    .lineWidth(0.5)
    .strokeColor("#999999")
    .stroke();
}

function drawDetailRow(ctx: RenderCtx, row: ReconDiffRow, y: number): void {
  const { doc } = ctx;
  const cells = reconRowToCells(row);
  doc.font("cjk").fontSize(TABLE_FONT_SIZE).fillColor("#111111");
  let x = PAGE_MARGIN;
  cells.forEach((cell, i) => {
    const width = COLUMN_WIDTHS[i] ?? 0;
    doc.text(clean(ctx, cell), x, y, { width: width - 3, lineBreak: false, ellipsis: true });
    x += width;
  });
}

function detailNote(shown: number, total: number): string {
  if (shown === 0) return "本期无差异记录。";
  if (total > PDF_DETAIL_LIMIT) {
    return `共 ${String(total)} 条差异，仅展示前 ${String(PDF_DETAIL_LIMIT)} 条，完整清单请使用 CSV 导出。`;
  }
  return `共 ${String(total)} 条差异，全部列示。`;
}

function drawDetailPage(
  ctx: RenderCtx,
  rows: readonly ReconDiffRow[],
  pageIndex: number,
  total: number,
): void {
  const { doc } = ctx;
  const title = pageIndex === 0 ? "三、差异明细" : `三、差异明细（续 ${String(pageIndex + 1)}）`;
  doc.font("cjk-bold").fontSize(11).fillColor("#111111").text(clean(ctx, title), PAGE_MARGIN, 28);
  doc
    .font("cjk")
    .fontSize(7.5)
    .fillColor("#555555")
    .text(clean(ctx, detailNote(rows.length, total)), PAGE_MARGIN, 42, { lineBreak: false });
  drawDetailHeader(ctx, 58);
  const start = pageIndex * DETAIL_ROWS_PER_PAGE;
  const end = Math.min(rows.length, start + DETAIL_ROWS_PER_PAGE);
  for (let i = start; i < end; i++) {
    const row = rows[i];
    if (row !== undefined) drawDetailRow(ctx, row, 72 + (i - start) * ROW_HEIGHT);
  }
}

function drawDetailPages(ctx: RenderCtx, input: ReconReportPdfInput): void {
  const rows = input.diffs.slice(0, PDF_DETAIL_LIMIT);
  const pages = Math.max(1, Math.ceil(rows.length / DETAIL_ROWS_PER_PAGE));
  for (let p = 0; p < pages; p++) {
    addPage(ctx, "landscape");
    drawDetailPage(ctx, rows, p, input.summary.diffCount);
  }
}

function drawFooters(ctx: RenderCtx): void {
  const { doc } = ctx;
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const size = ctx.pageSizes[i] ?? { width: PORTRAIT_W, height: PORTRAIT_H };
    doc
      .font("cjk")
      .fontSize(8)
      .fillColor("#555555")
      .opacity(1)
      .text(clean(ctx, `第 ${String(i + 1)} / ${String(range.count)} 页`), 0, size.height - 42, {
        width: size.width,
        align: "center",
        lineBreak: false,
      });
  }
}

/** 渲染 PDF 报告（封面 + 汇总 + 规则统计 + 差异明细 ≤200 行 + 每页水印 + 页码）。 */
export function renderReconReportPdf(input: ReconReportPdfInput): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "A4",
    margin: PAGE_MARGIN,
    bufferPages: true,
    autoFirstPage: false,
    info: { Title: "工时差异报告" },
  });
  doc.registerFont("cjk", FONT_REGULAR);
  doc.registerFont("cjk-bold", FONT_BOLD);
  const ctx: RenderCtx = {
    doc,
    supported: fontCodepoints(FONT_REGULAR),
    watermark: buildWatermarkText({
      userId: input.exportedBy,
      exportedAt: input.exportedAt,
      runId: input.summary.runId,
      exportId: input.exportId,
    }),
    pageSizes: [],
  };
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  const done = new Promise<Buffer>((resolve) => {
    doc.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
  });
  addPage(ctx, "portrait");
  drawCover(ctx, input);
  drawSummary(ctx, input.summary);
  drawRuleStats(ctx, input.summary);
  drawDetailPages(ctx, input);
  drawFooters(ctx);
  doc.end();
  return done;
}
