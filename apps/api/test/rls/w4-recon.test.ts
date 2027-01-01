// apps/api/test/rls/w4-recon.test.ts —— W4 差异比对端到端（真实 PG）：落库 / 守恒 / 重跑 / 并发 / 跨租户 / RLS / 权限
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RoleCode } from "@wl/shared";
import { api, assertRealPostgres, boundSupplierTicket, db, startServer, ticketFor, type TestServer } from "./helpers.js";
import {
  asRecord, auditRows, chainOk, diffRowsOf, listOf, PERIOD, postRun, runsOf,
  seedBasic, setupRecon, sqlSums, tenantTx, type Ctx,
} from "./w4-recon-db.js";

let server: TestServer | undefined;

beforeAll(async () => {
  await assertRealPostgres();
  server = await startServer();
});

afterAll(async () => {
  await server?.close();
  await db().$disconnect();
});

function base(): string {
  if (!server) throw new Error("SERVER_NOT_READY");
  return server.baseUrl;
}

function query(ctx: Ctx, extra = ""): string {
  return `/v1/recon/diffs?supplierId=${ctx.supplierId}&period=${PERIOD}${extra}`;
}

describe("W4 比对落库与守恒（真实 PG）", () => {
  it("POST runs：run 落库 SUCCEEDED，计数 / 守恒合计 / 8 条规则统计一致", async () => {
    const ctx = await setupRecon();
    await seedBasic(ctx);
    const res = await postRun(base(), ctx);
    expect(res.status).toBe(200);
    expect(res.json["ok"]).toBe(true);
    const data = asRecord(res.json["data"]);
    expect(data).toMatchObject({
      supplierId: ctx.supplierId, period: PERIOD, status: "SUCCEEDED",
      timesheetCount: 7, attendanceCount: 6, diffCount: 8,
      declaredTotalCents: 179199, attendanceBaseTotalCents: 180199, deltaNetCents: -1000,
    });
    expect(listOf(data["byRule"]).map((r) => [r["ruleCode"], r["count"], r["deltaCents"]])).toEqual([
      ["R-01", 2, -1000], ["R-02", 1, 0], ["R-03", 1, 16000], ["R-04", 1, -16000],
      ["R-05", 1, 0], ["R-06", 0, 0], ["R-07", 1, 0], ["R-08", 1, 0],
    ]);

    const runs = await runsOf(ctx);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "SUCCEEDED", diff_count: 8, timesheet_count: 7, attendance_count: 6 });
    expect(Number(runs[0]?.declared_total_cents)).toBe(179199);
    expect(Number(runs[0]?.total_delta_cents)).toBe(-1000);
  });

  it("落库守恒：recon_diff 8 条与 SQL 独立复算一致（申报 − 基准 = 净额）", async () => {
    const ctx = await setupRecon();
    await seedBasic(ctx);
    const runId = String(asRecord((await postRun(base(), ctx)).json["data"])["runId"]);
    const diffs = await diffRowsOf(ctx, runId);
    expect(diffs.map((d) => [d.rule_code, d.work_date.toISOString().slice(0, 10), Number(d.amount_delta_cents)])).toEqual([
      ["R-01", "2026-03-02", 1000], ["R-01", "2026-03-07", -2000], ["R-02", "2026-03-07", 0],
      ["R-03", "2026-03-03", 16000], ["R-04", "2026-03-04", -16000], ["R-05", "2026-03-06", 0],
      ["R-07", "2026-03-07", 0], ["R-08", "2026-03-08", 0],
    ]);
    expect(diffs.find((d) => d.rule_code === "R-04")?.item_id).toBeNull();
    expect(diffs.filter((d) => d.status === "OPEN")).toHaveLength(8);
    const sums = await sqlSums(ctx);
    expect(Number(sums.declared)).toBe(179199);
    expect(Number(sums.delta)).toBe(-1000);
    expect(179199 - 180199).toBe(Number(sums.delta));
  });
});

describe("W4 查询接口（真实 PG）", () => {
  it("GET run / diffs / summary：分页、过滤、12 列字段与守恒 balanced", async () => {
    const ctx = await setupRecon();
    await seedBasic(ctx);
    const runId = String(asRecord((await postRun(base(), ctx)).json["data"])["runId"]);

    const gotRun = await api(base(), `/v1/recon/runs/${runId}`, { token: ctx.token });
    expect(gotRun.status).toBe(200);
    expect(asRecord(gotRun.json["data"])).toMatchObject({ runId, status: "SUCCEEDED", diffCount: 8, deltaNetCents: -1000 });

    const list = await api(base(), query(ctx), { token: ctx.token });
    expect(list.status).toBe(200);
    const listData = asRecord(list.json["data"]);
    expect(listData).toMatchObject({ runId, total: 8, page: 1, pageSize: 50 });
    const items = listOf(listData["items"]);
    expect(items.map((i) => i["ruleCode"])).toEqual(["R-01", "R-01", "R-02", "R-03", "R-04", "R-05", "R-07", "R-08"]);
    expect(items[3]).toMatchObject({
      ruleCode: "R-03", ruleName: "有申报无考勤", supplierName: "比对供应商", period: PERIOD,
      workerMasked: "张*", idLast4: "1234", workDate: "2026-03-03", declaredHalfSteps: 16,
      attendanceHalfSteps: null, declaredAmountCents: 16000, amountDeltaCents: 16000, status: "OPEN",
    });
    expect(items[4]).toMatchObject({
      ruleCode: "R-04", declaredHalfSteps: 0, attendanceHalfSteps: 16,
      declaredAmountCents: null, amountDeltaCents: -16000,
    });

    const filtered = await api(base(), query(ctx, "&ruleCode=R-01"), { token: ctx.token });
    expect(asRecord(filtered.json["data"])["total"]).toBe(2);
    const paged = await api(base(), query(ctx, "&page=2&pageSize=3"), { token: ctx.token });
    expect(listOf(asRecord(paged.json["data"])["items"]).map((i) => i["ruleCode"])).toEqual(["R-03", "R-04", "R-05"]);

    const summary = await api(base(), `/v1/recon/summary?supplierId=${ctx.supplierId}&period=${PERIOD}`, { token: ctx.token });
    expect(summary.status).toBe(200);
    expect(asRecord(summary.json["data"])).toMatchObject({
      runId, declaredTotalCents: 179199, attendanceBaseTotalCents: 180199,
      deltaNetCents: -1000, diffCount: 8, balanced: true,
    });
  });
});

describe("W4 重跑与规则配置（真实 PG）", () => {
  it("PATCH 停用 R-03 → 重跑旧 run SUPERSEDED、当前清单只看新 run、显式 runId 回看旧 run", async () => {
    const ctx = await setupRecon();
    await seedBasic(ctx);
    const run1 = String(asRecord((await postRun(base(), ctx)).json["data"])["runId"]);

    const patch = await api(base(), "/v1/recon/rules/R-03", { method: "PATCH", token: ctx.token, body: { enabled: false } });
    expect(patch.status).toBe(200);
    expect(asRecord(patch.json["data"])).toMatchObject({
      code: "R-03", name: "有申报无考勤", type: "AMOUNT", enabled: false, config: {}, defaults: {},
    });
    const rules = await api(base(), "/v1/recon/rules", { token: ctx.token });
    const r03 = listOf(asRecord(rules.json["data"])["rules"]).find((r) => r["code"] === "R-03");
    expect(r03).toMatchObject({ enabled: false, config: {}, defaults: {} });

    const second = await postRun(base(), ctx);
    const run2 = String(asRecord(second.json["data"])["runId"]);
    expect(run2).not.toBe(run1);
    expect(asRecord(second.json["data"])).toMatchObject({
      status: "SUCCEEDED", diffCount: 7, declaredTotalCents: 179199,
      attendanceBaseTotalCents: 196199, deltaNetCents: -17000,
    });

    const runs = await runsOf(ctx);
    expect(runs.map((r) => [r.id, r.status, r.diff_count])).toEqual([
      [run1, "SUPERSEDED", 8], [run2, "SUCCEEDED", 7],
    ]);

    const current = await api(base(), query(ctx), { token: ctx.token });
    const currentData = asRecord(current.json["data"]);
    expect(currentData["runId"]).toBe(run2);
    expect(currentData["total"]).toBe(7);
    expect(listOf(currentData["items"]).some((i) => i["ruleCode"] === "R-03")).toBe(false);

    const old = await api(base(), query(ctx, `&runId=${run1}`), { token: ctx.token });
    expect(asRecord(old.json["data"])).toMatchObject({ runId: run1, total: 8 });
    const oldRun = await api(base(), `/v1/recon/runs/${run1}`, { token: ctx.token });
    expect(asRecord(oldRun.json["data"])).toMatchObject({ status: "SUPERSEDED", diffCount: 8 });

    const summary = await api(base(), `/v1/recon/summary?supplierId=${ctx.supplierId}&period=${PERIOD}`, { token: ctx.token });
    expect(asRecord(summary.json["data"])).toMatchObject({ runId: run2, deltaNetCents: -17000, balanced: true });
  });
});

describe("W4 跨租户写审计（真实 PG）", () => {
  it("跨租户写：B 用 A 供应商或不存在的供应商 POST runs → 404 + CROSS_TENANT_WRITE 审计，不落库", async () => {
    const a = await setupRecon();
    await seedBasic(a);
    const b = await setupRecon();
    const missingId = randomUUID();
    expect((await postRun(base(), b, a.supplierId)).status).toBe(404);
    const missing = await postRun(base(), b, missingId);
    expect(missing.status).toBe(404);
    expect(missing.json["code"]).toBe("RESOURCE_NOT_FOUND");
    expect(await runsOf(b)).toEqual([]);

    const audits = await auditRows(b);
    expect(audits).toHaveLength(2);
    expect(audits.map((r) => r.action)).toEqual(["CROSS_TENANT_WRITE", "CROSS_TENANT_WRITE"]);
    expect(audits.map((r) => r.resource_type)).toEqual(["supplier", "supplier"]);
    expect(audits.map((r) => r.resource_id).sort()).toEqual([a.supplierId, missingId].sort());
    expect(await chainOk(b.tenantId)).toBe(true);
  });
});

describe("W4 跨租户读与导出（真实 PG）", () => {
  it("跨租户读/导出：B 读 A 的 run/diffs/summary/export/pdf 全 404，直连读不到 A 差异", async () => {
    const a = await setupRecon();
    await seedBasic(a);
    const b = await setupRecon();
    const runId = String(asRecord((await postRun(base(), a)).json["data"])["runId"]);
    const paths = [
      `/v1/recon/runs/${runId}`,
      query(a),
      query(a, `&runId=${runId}`),
      `/v1/recon/summary?supplierId=${a.supplierId}&period=${PERIOD}`,
      `/v1/recon/diffs/export?supplierId=${a.supplierId}&period=${PERIOD}`,
      `/v1/recon/runs/${runId}/report.pdf`,
    ];
    for (const path of paths) {
      const res = await api(base(), path, { token: b.token });
      expect(res.status).toBe(404);
      expect(res.json["code"]).toBe("RESOURCE_NOT_FOUND");
    }
    expect(await diffRowsOf(b, runId)).toEqual([]);
    expect(await auditRows(b)).toEqual([]);
  });
});

describe("W4 RLS 与权限（真实 PG）", () => {
  it("无租户变量直连 recon_run/recon_diff 0 行；individual 全拒 403；supplier 只读（写/导出 403）", async () => {
    const ctx = await setupRecon();
    await seedBasic(ctx);
    const runId = String(asRecord((await postRun(base(), ctx)).json["data"])["runId"]);
    const rawRuns = await db().$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM recon_run`;
    const rawDiffs = await db().$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM recon_diff`;
    expect(Number(rawRuns[0]?.n)).toBe(0);
    expect(Number(rawDiffs[0]?.n)).toBe(0);

    const individual = ticketFor(ctx.tenantId, [RoleCode.INDIVIDUAL]);
    const cases: Array<[string, string]> = [
      ["POST", "/v1/recon/runs"],
      ["GET", query(ctx)],
      ["GET", `/v1/recon/summary?supplierId=${ctx.supplierId}&period=${PERIOD}`],
      ["GET", "/v1/recon/rules"],
      ["GET", `/v1/recon/diffs/export?supplierId=${ctx.supplierId}&period=${PERIOD}`],
      ["GET", `/v1/recon/runs/${runId}/report.pdf`],
      ["PATCH", "/v1/recon/rules/R-01"],
    ];
    for (const [method, path] of cases) {
      const body = method === "GET" ? undefined : method === "PATCH" ? { enabled: false } : { supplierId: ctx.supplierId, period: PERIOD };
      const res = await api(base(), path, { method, token: individual, body });
      expect(res.status).toBe(403);
      expect(res.json["code"]).toBe("PERM_DENIED");
    }

    // W5 §4.1 收紧：supplier 会话一律取绑定值；未绑定 403；传入他人 supplierId 被忽略。
    const supplier = await boundSupplierTicket(ctx.tenantId, ctx.supplierId);
    expect((await api(base(), query(ctx), { token: supplier })).status).toBe(200);
    expect((await api(base(), "/v1/recon/rules", { token: supplier })).status).toBe(200);
    expect((await api(base(), "/v1/recon/runs", { method: "POST", token: supplier, body: { supplierId: ctx.supplierId, period: PERIOD } })).status).toBe(403);
    expect((await api(base(), `/v1/recon/diffs/export?supplierId=${ctx.supplierId}&period=${PERIOD}`, { token: supplier })).status).toBe(403);
    expect((await api(base(), "/v1/recon/rules/R-01", { method: "PATCH", token: supplier, body: { enabled: false } })).status).toBe(403);
    expect(await runsOf(ctx)).toHaveLength(1);

    const other = randomUUID();
    const scoped = await api(base(), `/v1/recon/diffs?supplierId=${other}&period=${PERIOD}`, { token: supplier });
    const normal = await api(base(), query(ctx), { token: supplier });
    expect(scoped.status).toBe(200);
    expect(asRecord(scoped.json["data"])).toMatchObject({ total: asRecord(normal.json["data"])["total"] });

    const unbound = ticketFor(ctx.tenantId, [RoleCode.SUPPLIER]);
    const denied = await api(base(), query(ctx), { token: unbound });
    expect(denied.status).toBe(403);
    expect(denied.json["code"]).toBe("PERM_DENIED");
    expect(asRecord(denied.json["detail"])).toMatchObject({ reason: "SUPPLIER_NOT_BOUND" });
  });
});

describe("W4 并发与在途 run（真实 PG）", () => {
  it("同 (租户, 供应商, 账期) 已有 RUNNING：POST runs → 422 RECON_RUN_IN_PROGRESS，不新建 run", async () => {
    const ctx = await setupRecon();
    await seedBasic(ctx);
    await tenantTx(ctx.tenantId, (tx) => tx.recon_run.create({
      data: {
        tenant_id: ctx.tenantId, supplier_id: ctx.supplierId, period: PERIOD,
        status: "RUNNING", created_by: randomUUID(),
      },
    }));
    const res = await postRun(base(), ctx);
    expect(res.status).toBe(422);
    expect(res.json["code"]).toBe("VALIDATION_FAILED");
    expect(asRecord(res.json["detail"])).toMatchObject({ reason: "RECON_RUN_IN_PROGRESS" });
    const runs = await runsOf(ctx);
    expect(runs.map((r) => [r.status, r.diff_count])).toEqual([["RUNNING", 0]]);
  });

  it("并发 POST runs：仅 200/422，最终恰好一个 SUCCEEDED、无残留 RUNNING、差异完整", async () => {
    const ctx = await setupRecon();
    await seedBasic(ctx);
    const replies = await Promise.all([postRun(base(), ctx), postRun(base(), ctx)]);
    expect(replies.some((r) => r.status === 200)).toBe(true);
    for (const reply of replies) expect([200, 422]).toContain(reply.status);
    for (const reply of replies.filter((r) => r.status === 422)) {
      expect(reply.json["code"]).toBe("VALIDATION_FAILED");
      expect(asRecord(reply.json["detail"])).toMatchObject({ reason: "RECON_RUN_IN_PROGRESS" });
    }
    const runs = await runsOf(ctx);
    expect(runs.filter((r) => r.status === "SUCCEEDED")).toHaveLength(1);
    expect(runs.filter((r) => r.status === "RUNNING")).toHaveLength(0);
    expect(runs).toHaveLength(replies.filter((r) => r.status === 200).length);
    const winner = runs.find((r) => r.status === "SUCCEEDED");
    expect(winner?.diff_count).toBe(8);
    expect((await diffRowsOf(ctx, String(winner?.id))).length).toBe(8);
  });
});
