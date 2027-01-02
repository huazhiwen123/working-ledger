// apps/api/test/rls/w6-dispute-close.test.ts —— W6 步骤6 真实 PG：关闭回写 RESOLVED / 非法跃迁 / 参数 / 权限隔离 / 审计链
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RoleCode } from "@wl/shared";
import {
  api, assertRealPostgres, boundSupplierTicket, db, makeTenant, startServer, ticketFor, type TestServer,
} from "./helpers.js";
import { asRecord, chainOk, listOf, PERIOD, postRun, seedBasic, setupRecon, tenantTx, type Ctx } from "./w4-recon-db.js";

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

const PDF = Buffer.from("%PDF-1.7\n%%EOF");
const CLOSE_ACTION = "POST:DisputeController.close";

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
  expect((await api(base(), `/v1/recon/diffs/${diffId}/respond`, {
    method: "POST", token: supplier, body: { action: "DISPUTE", remark: "当日未排班" },
  })).status).toBe(200);
  const rows = await tenantTx(ctx.tenantId, (tx) => tx.$queryRaw<Array<{ id: string }>>`SELECT id::text FROM dispute`);
  return { ctx, supplier, disputeId: rows[0]?.id ?? "", diffId };
}

function close(token: string, disputeId: string, body: unknown) {
  return api(base(), `/v1/disputes/${disputeId}/close`, { method: "POST", token, body });
}

async function uploadPdf(token: string, disputeId: string): Promise<number> {
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(PDF)], { type: "application/pdf" }), "evidence.bin");
  const res = await fetch(`${base()}/v1/disputes/${disputeId}/evidence`, {
    method: "POST", headers: { authorization: `Bearer ${token}` }, body: form,
  });
  return res.status;
}

interface DisputeRow {
  status: string;
  closed_by: string | null;
  closed_at: Date | null;
  close_remark: string | null;
}

async function disputeRow(ctx: Ctx, id: string): Promise<DisputeRow | undefined> {
  const rows = await tenantTx(ctx.tenantId, (tx) => tx.$queryRaw<DisputeRow[]>`
    SELECT status::text AS status, closed_by::text AS closed_by, closed_at, close_remark
    FROM dispute WHERE id = ${id}::uuid`);
  return rows[0];
}

interface DiffRow {
  status: string;
  resolved_by: string | null;
  resolved_at: Date | null;
  amount_delta_cents: bigint;
}

async function diffRow(ctx: Ctx, id: string): Promise<DiffRow | undefined> {
  const rows = await tenantTx(ctx.tenantId, (tx) => tx.$queryRaw<DiffRow[]>`
    SELECT status::text AS status, resolved_by::text AS resolved_by, resolved_at, amount_delta_cents
    FROM recon_diff WHERE id = ${id}::uuid`);
  return rows[0];
}

async function diffCounts(ctx: Ctx): Promise<{ total: number; resolved: number }> {
  const rows = await tenantTx(ctx.tenantId, (tx) => tx.$queryRaw<Array<{ total: number; resolved: number }>>`
    SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'RESOLVED')::int AS resolved FROM recon_diff`);
  return rows[0] ?? { total: 0, resolved: 0 };
}

interface AuditRow {
  action: string;
  actor_id: string;
  resource_type: string;
  resource_id: string;
}

async function auditsByAction(tenantId: string, action: string): Promise<AuditRow[]> {
  return tenantTx(tenantId, (tx) => tx.$queryRaw<AuditRow[]>`
    SELECT action, actor_id::text AS actor_id, resource_type, resource_id FROM audit_log
    WHERE action = ${action} ORDER BY created_at ASC, id ASC`);
}

describe("W6 关闭回写（真实 PG）", () => {
  it("EVIDENCE→CLOSED：200 + 争议回写（CLOSED/close_remark/closed_by/closed_at）+ HTTP 审计 + 链", async () => {
    const fx = await openDispute();
    expect(await uploadPdf(fx.supplier, fx.disputeId)).toBe(200);
    const operator = ticketFor(fx.ctx.tenantId, [RoleCode.OPERATOR]);
    const res = await close(operator, fx.disputeId, { closeRemark: "  协商一致关闭  " });
    expect(res.status).toBe(200);
    const data = asRecord(res.json["data"]);
    expect(data).toMatchObject({ disputeId: fx.disputeId, status: "CLOSED", diffId: fx.diffId, diffResolved: true });
    expect(Number.isFinite(Date.parse(String(data["closedAt"])))).toBe(true);

    const audits = await auditsByAction(fx.ctx.tenantId, CLOSE_ACTION);
    expect(audits).toHaveLength(1);
    expect(audits[0]?.resource_type).toBe("DisputeController");
    const actor = audits[0]?.actor_id ?? "";
    const d = await disputeRow(fx.ctx, fx.disputeId);
    expect(d).toMatchObject({ status: "CLOSED", closed_by: actor, close_remark: "协商一致关闭" });
    expect(d?.closed_at?.getTime() ?? 0).toBeGreaterThan(0);
    expect(await chainOk(fx.ctx.tenantId)).toBe(true);
  });

  it("关闭回写 recon_diff：RESOLVED + resolved_by/resolved_at + 仅本单 + 金额不变", async () => {
    const fx = await openDispute();
    expect(await uploadPdf(fx.supplier, fx.disputeId)).toBe(200);
    const before = await diffRow(fx.ctx, fx.diffId);
    expect(before?.status).toBe("DISPUTED");
    const countsBefore = await diffCounts(fx.ctx);
    const operator = ticketFor(fx.ctx.tenantId, [RoleCode.OPERATOR]);
    const res = await close(operator, fx.disputeId, { closeRemark: "协商一致关闭" });
    expect(res.status).toBe(200);
    const actor = (await auditsByAction(fx.ctx.tenantId, CLOSE_ACTION))[0]?.actor_id ?? "";

    const after = await diffRow(fx.ctx, fx.diffId);
    expect(after?.status).toBe("RESOLVED");
    expect(after?.resolved_by).toBe(actor);
    expect(after?.resolved_at?.getTime() ?? 0).toBeGreaterThan(0);
    expect(after?.amount_delta_cents).toBe(before?.amount_delta_cents);
    const countsAfter = await diffCounts(fx.ctx);
    expect(countsAfter.total).toBe(countsBefore.total);
    expect(countsAfter.resolved).toBe(countsBefore.resolved + 1);
    expect(await chainOk(fx.ctx.tenantId)).toBe(true);
  });

});

describe("W6 关闭跃迁与只关单（真实 PG）", () => {
  it("OPEN 无证据直接关；关闭后供应商不能再响应；CLOSED 再关 409", async () => {
    const fx = await openDispute();
    const admin = ticketFor(fx.ctx.tenantId, [RoleCode.FACTORY_ADMIN]);
    const ok = await close(admin, fx.disputeId, { closeRemark: "证据不足驳回" });
    expect(ok.status).toBe(200);
    expect(asRecord(ok.json["data"])).toMatchObject({ status: "CLOSED", diffResolved: true });
    expect((await diffRow(fx.ctx, fx.diffId))?.status).toBe("RESOLVED");

    const again = await close(admin, fx.disputeId, { closeRemark: "重复关闭" });
    expect(again.status).toBe(409);
    expect(again.json["code"]).toBe("STATE_TRANSITION_ILLEGAL");
    expect(asRecord(again.json["detail"])).toMatchObject({
      reason: "DISPUTE_TRANSITION_ILLEGAL", from: "CLOSED", to: "CLOSED",
    });

    const respond = await api(base(), `/v1/recon/diffs/${fx.diffId}/respond`, {
      method: "POST", token: fx.supplier, body: { action: "ACCEPT" },
    });
    expect(respond.status).toBe(409);
    expect(asRecord(respond.json["detail"])["reason"]).toBe("DIFF_NOT_OPEN");
    expect(await chainOk(fx.ctx.tenantId)).toBe(true);
  });

  it("ESCALATED 升级件可关；diff 已非 DISPUTED 时只关单 diffResolved=false", async () => {
    const fx = await openDispute();
    const admin = ticketFor(fx.ctx.tenantId, [RoleCode.FACTORY_ADMIN]);
    await tenantTx(fx.ctx.tenantId, (tx) => tx.$queryRaw`
      UPDATE dispute SET escalate_at = now() - interval '1 minute' WHERE id = ${fx.disputeId}::uuid`);
    expect((await api(base(), "/v1/admin/disputes/sweep", { method: "POST", token: admin })).status).toBe(200);
    expect((await disputeRow(fx.ctx, fx.disputeId))?.status).toBe("ESCALATED");
    const res = await close(admin, fx.disputeId, { closeRemark: "升级后协商关闭" });
    expect(res.status).toBe(200);
    expect(asRecord(res.json["data"])).toMatchObject({ status: "CLOSED", diffResolved: true });
    expect((await diffRow(fx.ctx, fx.diffId))?.status).toBe("RESOLVED");

    const fx2 = await openDispute();
    await tenantTx(fx2.ctx.tenantId, (tx) => tx.$queryRaw`
      UPDATE recon_diff SET status = 'ACCEPTED'::"DiffStatus" WHERE id = ${fx2.diffId}::uuid`);
    const operator = ticketFor(fx2.ctx.tenantId, [RoleCode.OPERATOR]);
    const only = await close(operator, fx2.disputeId, { closeRemark: "差异已失效，仅关单" });
    expect(only.status).toBe(200);
    expect(asRecord(only.json["data"])).toMatchObject({ status: "CLOSED", diffResolved: false });
    expect((await disputeRow(fx2.ctx, fx2.disputeId))?.status).toBe("CLOSED");
    expect(await diffRow(fx2.ctx, fx2.diffId)).toMatchObject({ status: "ACCEPTED", resolved_by: null, resolved_at: null });
  });
});

describe("W6 关闭参数、权限与隔离（真实 PG）", () => {
  it("缺理由/空白/超长 422 + 受控 reason；PII 400；争议仍 OPEN 且 diff 仍 DISPUTED", async () => {
    const fx = await openDispute();
    const admin = ticketFor(fx.ctx.tenantId, [RoleCode.FACTORY_ADMIN]);
    const cases: Array<[unknown, number, string, string | null]> = [
      [{}, 422, "VALIDATION_FAILED", "CLOSE_REMARK_REQUIRED"],
      [{ closeRemark: "   " }, 422, "VALIDATION_FAILED", "CLOSE_REMARK_REQUIRED"],
      [{ closeRemark: "x".repeat(501) }, 422, "VALIDATION_FAILED", "REMARK_TOO_LONG"],
      [{ closeRemark: "联系电话 13800138000" }, 400, "PII_IN_PAYLOAD", null],
    ];
    for (const [body, status, code, reason] of cases) {
      const res = await close(admin, fx.disputeId, body);
      expect(res.status).toBe(status);
      expect(res.json["code"]).toBe(code);
      if (reason !== null) expect(asRecord(res.json["detail"])["reason"]).toBe(reason);
    }
    expect((await disputeRow(fx.ctx, fx.disputeId))?.status).toBe("OPEN");
    expect((await diffRow(fx.ctx, fx.diffId))?.status).toBe("DISPUTED");
  });

  it("supplier 关闭 403；他租工厂 404 + CROSS_TENANT_WRITE；本租争议与差异不变", async () => {
    const fx = await openDispute();
    const supplierRes = await close(fx.supplier, fx.disputeId, { closeRemark: "供应商尝试关闭" });
    expect(supplierRes.status).toBe(403);

    const otherTenant = await makeTenant("他租工厂");
    const otherAdmin = ticketFor(otherTenant, [RoleCode.FACTORY_ADMIN]);
    const cross = await close(otherAdmin, fx.disputeId, { closeRemark: "跨租关闭" });
    expect(cross.status).toBe(404);
    expect(cross.json["code"]).toBe("RESOURCE_NOT_FOUND");
    const events = await auditsByAction(otherTenant, "CROSS_TENANT_WRITE");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ resource_type: "dispute", resource_id: fx.disputeId });

    expect((await disputeRow(fx.ctx, fx.disputeId))?.status).toBe("OPEN");
    expect((await diffRow(fx.ctx, fx.diffId))?.status).toBe("DISPUTED");
    expect(await chainOk(otherTenant)).toBe(true);
    expect(await chainOk(fx.ctx.tenantId)).toBe(true);
  });
});
