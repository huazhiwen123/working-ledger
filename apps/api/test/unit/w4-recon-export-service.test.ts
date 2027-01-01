// apps/api/test/unit/w4-recon-export-service.test.ts —— W4 导出编排：CSV/PDF 内容、文件名、过滤、上限、404、EXPORT:* 审计
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ReconDiffExportQueryDto } from "../../src/modules/recon/dto/recon.dto.js";
import type { ReconDiffRecord, ReconRunRecord } from "../../src/modules/recon/recon-records.js";
import { att, ts } from "./w4-recon-fixtures.js";
import {
  caught,
  makeReconService,
  run,
  SUPPLIER_ID,
  USER_ID,
  type FakeReconRepo,
} from "./w4-recon-fake-repo.js";

const PERIOD = "2026-03";

function seedBasic(repo: FakeReconRepo): void {
  repo.workerNames = { W1: { name: "张*", idLast4: "1234" }, W2: { name: "李*", idLast4: "5678" } };
  repo.items = [
    ts("t1", "W1", "2026-03-02", 16, 2000),
    ts("t2", "W1", "2026-03-03", 16, 2000),
    ts("t3", "W2", "2026-03-04", 8, 2000),
  ];
  repo.attendances = [att("W1", "2026-03-02", 16), att("W1", "2026-03-03", 8), att("W2", "2026-03-05", 8)];
}

function exportQuery(over: Record<string, unknown> = {}): ReconDiffExportQueryDto {
  return ReconDiffExportQueryDto.parse({ supplierId: SUPPLIER_ID, period: PERIOD, ...over });
}

function runRecord(over: Partial<ReconRunRecord> = {}): ReconRunRecord {
  return {
    id: randomUUID(),
    supplierId: SUPPLIER_ID,
    period: PERIOD,
    status: "SUCCEEDED",
    timesheetCount: 1,
    attendanceCount: 1,
    diffCount: 0,
    declaredTotalCents: 0,
    attendanceBaseTotalCents: 0,
    deltaNetCents: 0,
    createdBy: USER_ID,
    createdAt: "2026-03-31T00:00:00.000Z",
    finishedAt: "2026-03-31T00:00:01.000Z",
    ...over,
  };
}

function diffRecord(over: Partial<ReconDiffRecord> = {}): ReconDiffRecord {
  return {
    id: randomUUID(),
    runId: "00000000-0000-4000-8000-000000000000",
    ruleCode: "R-01",
    supplierName: "测试供应商",
    period: PERIOD,
    workerId: "W1",
    workerMasked: "张*",
    idLast4: "1234",
    workDate: "2026-03-02",
    amountDeltaCents: 0,
    status: "OPEN",
    respondedAt: null,
    respondRemark: null,
    detail: {},
    ...over,
  };
}

function pushDiffs(repo: FakeReconRepo, runId: string, count: number): void {
  for (let i = 0; i < count; i++) repo.diffs.push({ runId, record: diffRecord() });
}

describe("W4 exportCsv：12 列 CSV、文件名、EXPORT 审计", () => {
  it("默认取最新 SUCCEEDED run：BOM + 表头 + 3 行差异；文件名含账期与 runId 短码；审计 payload 为查询条件", async () => {
    const { service, repo, security } = makeReconService();
    seedBasic(repo);
    const created = await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    const out = await run(() => service.exportCsv(exportQuery()));
    expect(out.rowCount).toBe(3);
    expect(out.filename).toBe(`recon-diffs-${PERIOD}-${created.runId.slice(0, 8)}.csv`);
    expect(out.body.toString("utf8").startsWith("\uFEFF")).toBe(true);
    const lines = out.body.toString("utf8").slice(1).split("\r\n").filter((l) => l !== "");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(
      "差异编号,规则,供应商,账期,工人,证件后 4 位,工作日期,申报工时（小时）,考勤工时（小时）,申报金额（元）,差异金额（元）,状态",
    );
    expect(lines[1]).toContain("R-01 工时不一致");
    expect(lines[2]).toContain("R-03 有申报无考勤");
    expect(lines[3]).toContain("R-04 有考勤无申报");
    expect(security.events).toHaveLength(1);
    expect(security.events[0]).toMatchObject({
      action: "EXPORT:ReconController.exportDiffs",
      resourceType: "ReconController",
      resourceId: out.exportId,
      payload: { supplierId: SUPPLIER_ID, period: PERIOD, runId: created.runId, status: null, ruleCode: null },
    });
    expect(out.exportId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("过滤 status / ruleCode 与显式 runId：只导出命中行，审计记录过滤条件", async () => {
    const { service, repo, security } = makeReconService();
    seedBasic(repo);
    const created = await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    const only = await run(() =>
      service.exportCsv(exportQuery({ runId: created.runId, ruleCode: "R-01", status: "OPEN" })),
    );
    expect(only.rowCount).toBe(1);
    expect(only.body.toString("utf8")).toContain("R-01 工时不一致");
    expect(only.body.toString("utf8")).not.toContain("R-03");
    expect(security.events[0]?.payload).toEqual({
      supplierId: SUPPLIER_ID,
      period: PERIOD,
      runId: created.runId,
      status: "OPEN",
      ruleCode: "R-01",
    });
  });

});

describe("W4 exportCsv：404 与 run 归属校验", () => {
  it("无 run：404，不写审计；runId 与供应商/账期不一致：404", async () => {
    const { service, repo, security } = makeReconService();
    const err = await caught(run(() => service.exportCsv(exportQuery())));
    expect(err).toMatchObject({ code: "RESOURCE_NOT_FOUND", httpStatus: 404 });
    seedBasic(repo);
    const created = await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    const mismatch = await caught(
      run(() => service.exportCsv(exportQuery({ runId: created.runId, period: "2026-04" }))),
    );
    expect(mismatch).toMatchObject({ code: "RESOURCE_NOT_FOUND", httpStatus: 404 });
    expect(security.events).toEqual([]);
  });
});

describe("W4 exportCsv：5,000 行上限（EXPORT_TOO_LARGE）", () => {
  it("5,001 行：422 VALIDATION_FAILED detail.reason=EXPORT_TOO_LARGE，不写审计", async () => {
    const { service, repo, security } = makeReconService();
    const runRow = runRecord({ diffCount: 5001 });
    repo.runs.push(runRow);
    pushDiffs(repo, runRow.id, 5001);
    const err = await caught(run(() => service.exportCsv(exportQuery())));
    expect(err).toMatchObject({ code: "VALIDATION_FAILED", httpStatus: 422 });
    expect(err.detail).toMatchObject({ reason: "EXPORT_TOO_LARGE" });
    expect(security.events).toEqual([]);
  });

  it("恰好 5,000 行：允许导出（上限为闭区间）", async () => {
    const { service, repo, security } = makeReconService();
    const runRow = runRecord({ diffCount: 5000 });
    repo.runs.push(runRow);
    pushDiffs(repo, runRow.id, 5000);
    const out = await run(() => service.exportCsv(exportQuery()));
    expect(out.rowCount).toBe(5000);
    expect(out.body.toString("utf8").split("\r\n").filter((l) => l !== "")).toHaveLength(5001);
    expect(security.events).toHaveLength(1);
  });
});

describe("W4 reportPdf：PDF 报告、文件名、截断、404 与 EXPORT 审计", () => {
  it("生成 PDF：%PDF 头、文件名含账期与 runId 短码、审计 action=EXPORT:ReconController.reportPdf", async () => {
    const { service, repo, security } = makeReconService();
    seedBasic(repo);
    const created = await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    const out = await run(() => service.reportPdf(created.runId));
    expect(out.filename).toBe(`recon-report-${PERIOD}-${created.runId.slice(0, 8)}.pdf`);
    expect(out.body.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(out.body.toString("latin1").trimEnd().endsWith("%%EOF")).toBe(true);
    expect(security.events).toHaveLength(1);
    expect(security.events[0]).toMatchObject({
      action: "EXPORT:ReconController.reportPdf",
      resourceType: "ReconController",
      resourceId: out.exportId,
      payload: { runId: created.runId },
    });
  });

  it("差异超过 200 行：只取前 200 行渲染（1 页封面 + 5 页明细 = 6 页），审计仍记录 runId", async () => {
    const { service, repo, security } = makeReconService();
    seedBasic(repo);
    const created = await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    pushDiffs(repo, created.runId, 250);
    const out = await run(() => service.reportPdf(created.runId));
    const pages = (out.body.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
    expect(pages).toBe(6);
    expect(security.events).toHaveLength(1);
    expect(security.events[0]?.action).toBe("EXPORT:ReconController.reportPdf");
  });

  it("runId 不存在（或跨租户）：404，不生成 PDF、不写审计", async () => {
    const { service, repo, security } = makeReconService();
    const err = await caught(run(() => service.reportPdf(randomUUID())));
    expect(err).toMatchObject({ code: "RESOURCE_NOT_FOUND", httpStatus: 404 });
    expect(repo.runs).toEqual([]);
    expect(security.events).toEqual([]);
  });
});
