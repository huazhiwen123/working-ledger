// apps/api/test/unit/w4-recon-service.test.ts —— W4 接口层编排（FakeRepo，不碰 DB）：比对 / 查询 / 清单 / 汇总 / 错误映射
import { describe, expect, it } from "vitest";
import { MAX_RECON_ROWS, previousPeriod } from "../../src/modules/recon/recon.service.js";
import { ReconDiffQueryDto } from "../../src/modules/recon/dto/recon.dto.js";
import { att, ts } from "./w4-recon-fixtures.js";
import {
  OTHER_SUPPLIER_ID,
  SUPPLIER_ID,
  USER_ID,
  caught,
  makeReconService,
  run,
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
  repo.attendances = [
    att("W1", "2026-03-02", 16),
    att("W1", "2026-03-03", 8),
    att("W2", "2026-03-05", 8),
  ];
}

function query(over: Record<string, unknown> = {}): ReconDiffQueryDto {
  return ReconDiffQueryDto.parse({ supplierId: SUPPLIER_ID, period: PERIOD, ...over });
}

describe("W4 createRun 成功：取数 → 引擎 → 落库 → 返回守恒汇总", () => {
  it("计数 / 合计 / 净额 / 8 条规则统计；上一账期取 2026-02；差异草稿落库", async () => {
    const { service, repo, security } = makeReconService();
    seedBasic(repo);
    const res = await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    expect(res).toMatchObject({
      supplierId: SUPPLIER_ID,
      period: PERIOD,
      status: "SUCCEEDED",
      timesheetCount: 3,
      attendanceCount: 3,
      diffCount: 3,
      declaredTotalCents: 40000,
      attendanceBaseTotalCents: 32000,
      deltaNetCents: 8000,
      createdBy: USER_ID,
    });
    expect(res.byRule).toHaveLength(8);
    const byCode = Object.fromEntries(res.byRule.map((r) => [r.ruleCode, r]));
    expect(byCode["R-01"]).toMatchObject({ name: "工时不一致", type: "AMOUNT", count: 1, deltaCents: 8000 });
    expect(byCode["R-03"]).toMatchObject({ name: "有申报无考勤", type: "AMOUNT", count: 1, deltaCents: 8000 });
    expect(byCode["R-04"]).toMatchObject({ name: "有考勤无申报", type: "AMOUNT", count: 1, deltaCents: -8000 });
    expect(byCode["R-02"]).toMatchObject({ count: 0, deltaCents: 0 });
    expect(repo.prevPeriodsQueried).toEqual(["2026-02"]);
    expect(repo.createdInputs).toHaveLength(1);
    expect(repo.createdInputs[0]?.diffs.map((d) => [d.ruleCode, d.workDate, d.amountDeltaCents])).toEqual([
      ["R-01", "2026-03-03", 8000],
      ["R-03", "2026-03-04", 8000],
      ["R-04", "2026-03-05", -8000],
    ]);
    expect(security.events).toEqual([]);
  });
});

describe("W4 createRun 错误映射：404 审计 / 并发 422 / 超限 422", () => {
  it("供应商不在本租户：404 + CROSS_TENANT_WRITE 审计，不落库（D11）", async () => {
    const { service, repo, security } = makeReconService();
    repo.supplierOk = false;
    const err = await caught(run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD })));
    expect(err).toMatchObject({ code: "RESOURCE_NOT_FOUND", httpStatus: 404 });
    expect(repo.createdInputs).toEqual([]);
    expect(security.events).toHaveLength(1);
    expect(security.events[0]).toMatchObject({
      action: "CROSS_TENANT_WRITE",
      resourceType: "supplier",
      resourceId: SUPPLIER_ID,
      payload: { supplierId: SUPPLIER_ID, period: PERIOD },
    });
  });

  it("并发同账期（唯一索引冲突）：422 RECON_RUN_IN_PROGRESS（D3）", async () => {
    const { service, repo } = makeReconService();
    seedBasic(repo);
    repo.forceConflict = true;
    const err = await caught(run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD })));
    expect(err.code).toBe("VALIDATION_FAILED");
    expect(err.httpStatus).toBe(422);
    expect(err.detail).toMatchObject({ reason: "RECON_RUN_IN_PROGRESS" });
  });

  it("超限（> 10,000 条申报）：422 RECON_TOO_LARGE，不进入引擎与落库（D4）", async () => {
    const { service, repo } = makeReconService();
    repo.items = Array.from({ length: MAX_RECON_ROWS + 1 }, (_, i) => ts(`t${String(i)}`, "W1", "2026-03-02"));
    const err = await caught(run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD })));
    expect(err.httpStatus).toBe(422);
    expect(err.detail).toMatchObject({ reason: "RECON_TOO_LARGE" });
    expect(repo.createdInputs).toEqual([]);
  });
});

describe("W4 getRun / listDiffs：落库结果查询与 12 列映射", () => {
  it("getRun 返回同一汇总；不存在 404", async () => {
    const { service, repo } = makeReconService();
    seedBasic(repo);
    const created = await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    const fetched = await run(() => service.getRun(created.runId));
    expect(fetched).toEqual(created);
    const err = await caught(run(() => service.getRun("66666666-6666-4666-8666-666666666666")));
    expect(err).toMatchObject({ code: "RESOURCE_NOT_FOUND", httpStatus: 404 });
  });

  it("差异清单：默认取最新 SUCCEEDED run；字段与 12 列映射（detail 缺失 → null）", async () => {
    const { service, repo } = makeReconService();
    seedBasic(repo);
    const created = await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    const list = await run(() => service.listDiffs(query()));
    expect(list).toMatchObject({ runId: created.runId, total: 3, page: 1, pageSize: 50 });
    expect(list.items).toHaveLength(3);
    expect(list.items[0]).toMatchObject({
      ruleCode: "R-01",
      ruleName: "工时不一致",
      supplierName: "测试供应商",
      period: PERIOD,
      workerMasked: "张*",
      idLast4: "1234",
      workDate: "2026-03-03",
      declaredHalfSteps: 16,
      attendanceHalfSteps: 8,
      declaredAmountCents: 16000,
      amountDeltaCents: 8000,
      status: "OPEN",
    });
    expect(list.items[0]?.detail).toMatchObject({ rateCents: 2000, baseAmountCents: 8000 });
    expect(list.items[1]).toMatchObject({ ruleCode: "R-03", declaredHalfSteps: 8, attendanceHalfSteps: null });
    expect(list.items[2]).toMatchObject({
      ruleCode: "R-04",
      workerMasked: "李*",
      workDate: "2026-03-05",
      declaredHalfSteps: 0,
      attendanceHalfSteps: 8,
      declaredAmountCents: null,
      amountDeltaCents: -8000,
    });
  });
});

describe("W4 listDiffs：过滤分页 / 重跑历史 / 404", () => {
  it("过滤（ruleCode / status）与分页（page / pageSize）", async () => {
    const { service, repo } = makeReconService();
    seedBasic(repo);
    await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    const byRule = await run(() => service.listDiffs(query({ ruleCode: "R-03" })));
    expect(byRule.total).toBe(1);
    expect(byRule.items.map((i) => i.ruleCode)).toEqual(["R-03"]);
    const resolved = await run(() => service.listDiffs(query({ status: "RESOLVED" })));
    expect(resolved).toMatchObject({ total: 0, items: [] });
    const page1 = await run(() => service.listDiffs(query({ pageSize: "2", page: "1" })));
    expect(page1).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(page1.items).toHaveLength(2);
    const page2 = await run(() => service.listDiffs(query({ pageSize: "2", page: "2" })));
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0]?.ruleCode).toBe("R-04");
  });

  it("重跑：旧 run 置 SUPERSEDED，默认清单只看新 run，显式 runId 仍可回看旧 run", async () => {
    const { service, repo } = makeReconService();
    seedBasic(repo);
    const first = await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    const second = await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    expect(second.runId).not.toBe(first.runId);
    expect((await run(() => service.getRun(first.runId))).status).toBe("SUPERSEDED");
    expect((await run(() => service.listDiffs(query()))).runId).toBe(second.runId);
    const old = await run(() => service.listDiffs(query({ runId: first.runId })));
    expect(old).toMatchObject({ runId: first.runId, total: 3 });
  });

  it("无 run / runId 不存在 / runId 与 supplierId 不一致：一律 404", async () => {
    const { service, repo } = makeReconService();
    seedBasic(repo);
    expect((await caught(run(() => service.listDiffs(query())))).httpStatus).toBe(404);
    const created = await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    expect((await caught(run(() => service.listDiffs(query({ runId: "55555555-5555-4555-8555-555555555555" }))))).httpStatus).toBe(404);
    const mismatch = await caught(run(() => service.listDiffs(query({ runId: created.runId, supplierId: OTHER_SUPPLIER_ID }))));
    expect(mismatch.httpStatus).toBe(404);
  });
});

describe("W4 summary：净额守恒（§9）与账期边界", () => {
  it("balanced=true 且与 run 合计一致；无 run 404", async () => {
    const { service, repo } = makeReconService();
    seedBasic(repo);
    expect((await caught(run(() => service.getSummary(SUPPLIER_ID, PERIOD)))).httpStatus).toBe(404);
    const created = await run(() => service.createRun({ supplierId: SUPPLIER_ID, period: PERIOD }));
    const summary = await run(() => service.getSummary(SUPPLIER_ID, PERIOD));
    expect(summary).toMatchObject({
      runId: created.runId,
      supplierId: SUPPLIER_ID,
      period: PERIOD,
      declaredTotalCents: 40000,
      attendanceBaseTotalCents: 32000,
      deltaNetCents: 8000,
      diffCount: 3,
      balanced: true,
    });
    expect(summary.byRule).toEqual(created.byRule);
    expect(summary.declaredTotalCents - summary.attendanceBaseTotalCents).toBe(summary.deltaNetCents);
  });

  it("previousPeriod：跨年与普通月份", () => {
    expect(previousPeriod("2026-01")).toBe("2025-12");
    expect(previousPeriod("2026-03")).toBe("2026-02");
    expect(previousPeriod("2026-12")).toBe("2026-11");
  });
});
