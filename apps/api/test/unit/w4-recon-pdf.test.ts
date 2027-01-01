// apps/api/test/unit/w4-recon-pdf.test.ts —— W4 PDF 报告（§8.2）：字体缺字兜底 / 水印文本 / 页数与中文渲染
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ReconDiffRow, ReconSummary } from "../../src/modules/recon/dto/recon.dto.js";
import { fontCodepoints, sanitizePdfText } from "../../src/modules/recon/recon-font.js";
import {
  buildWatermarkText,
  DETAIL_ROWS_PER_PAGE,
  formatDateTimeBeijing,
  PDF_DETAIL_LIMIT,
  renderReconReportPdf,
  shortId,
} from "../../src/modules/recon/recon-report-pdf.js";

const FONT_REGULAR = fileURLToPath(new URL("../../resources/fonts/NotoSansSC-Regular.ttf", import.meta.url));

function summary(over: Partial<ReconSummary> = {}): ReconSummary {
  return {
    runId: "0a000000-0000-4000-8000-000000000009",
    supplierId: "33333333-3333-4333-8333-333333333333",
    period: "2026-03",
    declaredTotalCents: 3520000,
    attendanceBaseTotalCents: 3400000,
    deltaNetCents: 120000,
    diffCount: 3,
    balanced: true,
    byRule: [
      { ruleCode: "R-01", name: "工时不一致", type: "AMOUNT", count: 1, deltaCents: 120000 },
      { ruleCode: "R-02", name: "重复申报", type: "HINT", count: 2, deltaCents: 0 },
    ],
    ...over,
  };
}

function diff(i: number): ReconDiffRow {
  return {
    diffId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    ruleCode: "R-01",
    ruleName: "工时不一致",
    supplierName: "示例劳务有限公司",
    period: "2026-03",
    workerMasked: "张*",
    idLast4: "1234",
    workDate: `2026-03-${String((i % 28) + 1).padStart(2, "0")}`,
    declaredHalfSteps: 16,
    attendanceHalfSteps: 15,
    declaredAmountCents: 17600,
    amountDeltaCents: 1100,
    status: "OPEN",
    respondedAt: null,
    respondRemark: null,
    historyResponded: false,
    detail: {},
  };
}

function pageCount(pdf: Buffer): number {
  return (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
}

function render(over: {
  summary?: Partial<ReconSummary>;
  diffs?: ReconDiffRow[];
  tenantName?: string;
  supplierName?: string;
}): Promise<Buffer> {
  const diffs = over.diffs ?? [diff(0)];
  return renderReconReportPdf({
    tenantName: over.tenantName ?? "示例工厂有限公司",
    supplierName: over.supplierName ?? "示例劳务有限公司",
    summary: summary({ diffCount: diffs.length, ...over.summary }),
    diffs,
    exportedBy: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    exportedAt: new Date("2026-12-31T14:20:30Z"),
    exportId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  });
}

describe("W4 PDF：字体字符集与缺字兜底", () => {
  it("Noto Sans SC 子集 cmap：含 ASCII/常用汉字/¥/…，不含扩展 B 区 𠮷", () => {
    const cp = fontCodepoints(FONT_REGULAR);
    expect(cp.size).toBe(7547);
    for (const ch of ["A", "z", "0", "张", "差", "¥", "…", "（"]) {
      expect(cp.has(ch.codePointAt(0) ?? 0)).toBe(true);
    }
    expect(cp.has("𠮷".codePointAt(0) ?? 0)).toBe(false);
  });

  it("sanitizePdfText：缺字替换为 ?；换行/制表保留；常用字原样", () => {
    const cp = fontCodepoints(FONT_REGULAR);
    expect(sanitizePdfText("张𠮷A", cp)).toBe("张?A");
    expect(sanitizePdfText("第一行\n第二行\t结束", cp)).toBe("第一行\n第二行\t结束");
    expect(sanitizePdfText("😀", cp)).toBe("?");
    expect(sanitizePdfText("", cp)).toBe("");
  });
});

describe("W4 PDF：水印文本与北京时间", () => {
  it("formatDateTimeBeijing：UTC → 北京时间（跨日/跨年）", () => {
    expect(formatDateTimeBeijing(new Date("2026-12-31T14:20:30Z"))).toBe("2026-12-31 22:20:30");
    expect(formatDateTimeBeijing(new Date("2026-12-31T16:00:00Z"))).toBe("2027-01-01 00:00:00");
    expect(formatDateTimeBeijing(new Date("2026-03-01T00:05:09Z"))).toBe("2026-03-01 08:05:09");
  });

  it("水印文本含导出人 userId / 导出时间 / 批次短码 / 导出流水短码；shortId 取前 8 位", () => {
    const runId = "0a000000-0000-4000-8000-000000000009";
    const exportId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    expect(shortId(runId)).toBe("0a000000");
    expect(shortId(exportId)).toBe("bbbbbbbb");
    const text = buildWatermarkText({
      userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      exportedAt: new Date("2026-12-31T14:20:30Z"),
      runId,
      exportId,
    });
    expect(text).toBe(
      "导出人 aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa / 导出时间 2026-12-31 22:20:30 / 批次 0a000000 / 导出流水 bbbbbbbb",
    );
  });
});

describe("W4 PDF：报告渲染（%PDF 头、页数、200 行上限、中文缺字不抛错）", () => {
  it("200 行明细：1 页封面汇总 + ceil(200/40)=5 页明细 = 6 页；%PDF 头与 %%EOF", async () => {
    const pdf = await render({ diffs: Array.from({ length: 200 }, (_, i) => diff(i)), summary: { diffCount: 250 } });
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(pdf.toString("latin1").trimEnd().endsWith("%%EOF")).toBe(true);
    expect(pageCount(pdf)).toBe(1 + Math.ceil(200 / DETAIL_ROWS_PER_PAGE));
    expect(pdf.length).toBeGreaterThan(20_000);
  });

  it("超过 200 行只渲染前 200 行；0 行仍出一页「本期无差异」；41 行 = 1 + 2 页", async () => {
    const capped = await render({ diffs: Array.from({ length: 250 }, (_, i) => diff(i)), summary: { diffCount: 250 } });
    expect(PDF_DETAIL_LIMIT).toBe(200);
    expect(pageCount(capped)).toBe(6);
    expect(pageCount(await render({ diffs: [] }))).toBe(2);
    expect(pageCount(await render({ diffs: Array.from({ length: 41 }, (_, i) => diff(i)) }))).toBe(3);
  });

  it("租户/供应商/工人含字体缺字（𠮷、emoji）与长文本：兜底为 ?，不抛错，PDF 有效", async () => {
    const pdf = await render({
      tenantName: "示例工厂𠮷有限公司",
      supplierName: "示例😀劳务有限公司",
      diffs: [diff(0), { ...diff(1), workerMasked: "李𠮷*", supplierName: "示例,劳务" }],
    });
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(pageCount(pdf)).toBe(2);
  });
});
