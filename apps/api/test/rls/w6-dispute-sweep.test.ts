// apps/api/test/rls/w6-dispute-sweep.test.ts —— W6 步骤5 真实 PG：到期升级/未到期/幂等/多租户/关闭不升/权限/系统审计
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RoleCode } from "@wl/shared";
import { api, assertRealPostgres, boundSupplierTicket, db, startServer, ticketFor, type TestServer } from "./helpers.js";
import { asRecord, chainOk, listOf, PERIOD, postRun, seedBasic, setupRecon, tenantTx, type Ctx } from "./w4-recon-db.js";

const SYSTEM_ACTOR = "00000000-0000-4000-8000-000000000000";
const SYSTEM_REQUEST = "SYSTEM:dispute-sweep";
const SYSTEM_ACTION = "SYSTEM:DisputeSweep.escalate";
const HTTP_SWEEP_ACTION = "POST:DisputeAdminController.sweep";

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

interface Fixture {
  ctx: Ctx;
  supplier: string;
  disputeId: string;
  diffId: string;
}

async function openDispute(): Promise<Fixture> {
  const ctx = await setupRecon();
  await seedBasic(ctx);
  expect((await postRun(base(), ctx)).status).toBe(200);
  const supplier = await boundSupplierTicket(ctx.tenantId, ctx.supplierId);
  const diffs = listOf(asRecord((await api(base(), `/v1/recon/diffs?period=${PERIOD}&pageSize=200`, { token: supplier })).json["data"])["items"]);
  const diffId = String(diffs[0]?.["diffId"]);
  const res = await api(base(), `/v1/recon/diffs/${diffId}/respond`, {
    method: "POST", token: supplier, body: { action: "DISPUTE", remark: "当日未排班" },
  });
  expect(res.status).toBe(200);
  const rows = await tenantTx(ctx.tenantId, (tx) => tx.$queryRaw<Array<{ id: string }>>`SELECT id::text FROM dispute`);
  return { ctx, supplier, disputeId: rows[0]?.id ?? "", diffId };
}

function sweep(token: string) {
  return api(base(), "/v1/admin/disputes/sweep", { method: "POST", token });
}

async function setEscalatePast(ctx: Ctx, disputeId: string): Promise<void> {
  await tenantTx(ctx.tenantId, (tx) => tx.$queryRaw`
    UPDATE dispute SET escalate_at = now() - interval '1 minute' WHERE id = ${disputeId}::uuid`);
}

interface DisputeDbRow {
  status: string;
  escalate_at: Date | null;
  escalated_at: Date | null;
  updated_at: Date;
}

async function disputeRow(ctx: Ctx, disputeId: string): Promise<DisputeDbRow | undefined> {
  const rows = await tenantTx(ctx.tenantId, (tx) => tx.$queryRaw<DisputeDbRow[]>`
    SELECT status::text, escalate_at, escalated_at, updated_at FROM dispute WHERE id = ${disputeId}::uuid`);
  return rows[0];
}

interface AuditRow {
  action: string;
  actor_id: string;
  request_id: string | null;
  resource_type: string;
  resource_id: string;
}

async function auditsByAction(ctx: Ctx, action: string): Promise<AuditRow[]> {
  return tenantTx(ctx.tenantId, (tx) => tx.$queryRaw<AuditRow[]>`
    SELECT action, actor_id::text AS actor_id, request_id, resource_type, resource_id
    FROM audit_log WHERE action = ${action} ORDER BY created_at ASC, id ASC`);
}

describe("W6 超期升级（真实 PG）", () => {
  it("未到期不升；拨到过去后手动 sweep 置 ESCALATED + escalated_at", async () => {
    const fx = await openDispute();
    const admin = ticketFor(fx.ctx.tenantId, [RoleCode.FACTORY_ADMIN]);
    const early = await sweep(admin);
    expect(early.status).toBe(200);
    expect(asRecord(early.json["data"])).toEqual({ escalated: 0 });
    expect((await disputeRow(fx.ctx, fx.disputeId))?.status).toBe("OPEN");
    expect(await auditsByAction(fx.ctx, SYSTEM_ACTION)).toHaveLength(0);

    await setEscalatePast(fx.ctx, fx.disputeId);
    const before = Date.now();
    const res = await sweep(admin);
    expect(asRecord(res.json["data"])).toEqual({ escalated: 1 });
    const row = await disputeRow(fx.ctx, fx.disputeId);
    expect(row?.status).toBe("ESCALATED");
    expect(row?.escalated_at).not.toBeNull();
    expect(row?.updated_at.getTime() ?? 0).toBeGreaterThanOrEqual(before - 2000);
  });

  it("升级逐单写系统审计（系统 actor/SYSTEM:dispute-sweep/payload 仅 disputeId）；重复 sweep 幂等；审计链通过", async () => {
    const fx = await openDispute();
    const admin = ticketFor(fx.ctx.tenantId, [RoleCode.FACTORY_ADMIN]);
    await setEscalatePast(fx.ctx, fx.disputeId);
    expect(asRecord((await sweep(admin)).json["data"])).toEqual({ escalated: 1 });

    const audits = await auditsByAction(fx.ctx, SYSTEM_ACTION);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: SYSTEM_ACTION, actor_id: SYSTEM_ACTOR, request_id: SYSTEM_REQUEST,
      resource_type: "dispute", resource_id: fx.disputeId,
    });
    const httpAudits = await auditsByAction(fx.ctx, HTTP_SWEEP_ACTION);
    expect(httpAudits.length).toBeGreaterThanOrEqual(1);
    expect(httpAudits.every((a) => a.actor_id !== SYSTEM_ACTOR)).toBe(true);

    const again = await sweep(admin);
    expect(asRecord(again.json["data"])).toEqual({ escalated: 0 });
    expect(await auditsByAction(fx.ctx, SYSTEM_ACTION)).toHaveLength(1);
    expect(await chainOk(fx.ctx.tenantId)).toBe(true);
  });
});

describe("W6 升级边界（真实 PG）", () => {
  it("EVIDENCE 状态到期同样升级；CLOSED 终态不升级", async () => {
    const fx = await openDispute();
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(Buffer.from("%PDF-1.7\n%%EOF"))], { type: "application/pdf" }), "e.pdf");
    const up = await fetch(`${base()}/v1/disputes/${fx.disputeId}/evidence`, {
      method: "POST", headers: { authorization: `Bearer ${fx.supplier}` }, body: form,
    });
    expect(up.status).toBe(200);
    expect((await disputeRow(fx.ctx, fx.disputeId))?.status).toBe("EVIDENCE");
    await setEscalatePast(fx.ctx, fx.disputeId);
    const res = await sweep(ticketFor(fx.ctx.tenantId, [RoleCode.OPERATOR]));
    expect(asRecord(res.json["data"])).toEqual({ escalated: 1 });
    expect((await disputeRow(fx.ctx, fx.disputeId))?.status).toBe("ESCALATED");

    const closed = await openDispute();
    await tenantTx(closed.ctx.tenantId, (tx) => tx.$queryRaw`
      UPDATE dispute SET status = 'CLOSED'::"DisputeStatus", close_remark = '已关闭',
        closed_at = now(), updated_at = now() WHERE id = ${closed.disputeId}::uuid`);
    await setEscalatePast(closed.ctx, closed.disputeId);
    const closedRes = await sweep(ticketFor(closed.ctx.tenantId, [RoleCode.FACTORY_ADMIN]));
    expect(asRecord(closedRes.json["data"])).toEqual({ escalated: 0 });
    expect((await disputeRow(closed.ctx, closed.disputeId))?.status).toBe("CLOSED");
    expect(await auditsByAction(closed.ctx, SYSTEM_ACTION)).toHaveLength(0);
  });
});

describe("W6 sweep 多租户与权限（真实 PG）", () => {
  it("dispute_due_tenants 列出到期租户；手动 sweep 仅升本租户，互不影响", async () => {
    const a = await openDispute();
    const b = await openDispute();
    await setEscalatePast(a.ctx, a.disputeId);
    await setEscalatePast(b.ctx, b.disputeId);
    const due = await db().$queryRaw<Array<{ tenant_id: string }>>`
      SELECT tenant_id::text AS tenant_id FROM dispute_due_tenants(200)`;
    const ids = due.map((r) => r.tenant_id);
    expect(ids).toContain(a.ctx.tenantId);
    expect(ids).toContain(b.ctx.tenantId);

    const sweepA = await sweep(ticketFor(a.ctx.tenantId, [RoleCode.FACTORY_ADMIN]));
    expect(asRecord(sweepA.json["data"])).toEqual({ escalated: 1 });
    expect((await disputeRow(a.ctx, a.disputeId))?.status).toBe("ESCALATED");
    expect((await disputeRow(b.ctx, b.disputeId))?.status).toBe("OPEN");
    const afterA = await db().$queryRaw<Array<{ tenant_id: string }>>`
      SELECT tenant_id::text AS tenant_id FROM dispute_due_tenants(200)`;
    expect(afterA.map((r) => r.tenant_id)).not.toContain(a.ctx.tenantId);

    const sweepB = await sweep(ticketFor(b.ctx.tenantId, [RoleCode.OPERATOR]));
    expect(asRecord(sweepB.json["data"])).toEqual({ escalated: 1 });
    expect((await disputeRow(b.ctx, b.disputeId))?.status).toBe("ESCALATED");
    expect(await auditsByAction(b.ctx, SYSTEM_ACTION)).toHaveLength(1);
    expect(await chainOk(b.ctx.tenantId)).toBe(true);
  });

  it("supplier/individual 调 sweep 403；无租户变量 UPDATE 0 行；函数仅 app_business 可执行", async () => {
    const fx = await openDispute();
    for (const token of [fx.supplier, ticketFor(fx.ctx.tenantId, [RoleCode.INDIVIDUAL])]) {
      const res = await sweep(token);
      expect(res.status).toBe(403);
      expect(res.json["code"]).toBe("PERM_DENIED");
    }
    await setEscalatePast(fx.ctx, fx.disputeId);
    const affected = await db().$executeRaw`
      UPDATE dispute SET status = 'ESCALATED'::"DisputeStatus", updated_at = now()
      WHERE id = ${fx.disputeId}::uuid`;
    expect(affected).toBe(0);
    expect((await disputeRow(fx.ctx, fx.disputeId))?.status).toBe("OPEN");
    const priv = await db().$queryRaw<Array<{ can_business: boolean; can_readonly: boolean }>>`
      SELECT has_function_privilege('app_business', 'dispute_due_tenants(integer)', 'EXECUTE') AS can_business,
             has_function_privilege('app_readonly', 'dispute_due_tenants(integer)', 'EXECUTE') AS can_readonly`;
    expect(priv[0]).toEqual({ can_business: true, can_readonly: false });
  });
});
