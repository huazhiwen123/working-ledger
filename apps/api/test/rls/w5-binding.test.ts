// apps/api/test/rls/w5-binding.test.ts —— W5 供应商绑定端到端（真实 PG）：建档绑定 / 幂等冲突 / 解绑 / me / 会话收紧 / 跨租户 / RLS
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RoleCode } from "@wl/shared";
import {
  api, assertRealPostgres, boundSupplierTicket, db, startServer, ticketFor, type TestServer,
} from "./helpers.js";
import { asRecord, auditRows, PERIOD, postRun, seedBasic, setupRecon, tenantTx } from "./w4-recon-db.js";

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

function phone(): string {
  return `139****${String(Math.floor(1000 + Math.random() * 9000))}`;
}

function memberOf(tenantId: string, phoneMasked: string) {
  return tenantTx(tenantId, (tx) =>
    tx.$queryRaw<Array<{ user_id: string; role_codes: string[]; supplier_id: string | null }>>`
      SELECT user_id, role_codes, supplier_id FROM member WHERE phone_masked = ${phoneMasked}`,
  );
}

function makeSupplier(tenantId: string): Promise<string> {
  const id = randomUUID();
  return tenantTx(tenantId, async (tx) => {
    await tx.$queryRaw`INSERT INTO supplier (id, tenant_id, name, credit_code) VALUES (${id}::uuid, ${tenantId}::uuid, 'W5 绑定供应商', ${randomUUID()})`;
    return id;
  });
}

describe("W5 绑定建档与查询（真实 PG）", () => {
  it("按手机号新建 supplier 成员并绑定：member 落库、自动审计留痕、重复绑定幂等", async () => {
    const ctx = await setupRecon();
    const p = phone();
    const res = await api(base(), `/v1/admin/suppliers/${ctx.supplierId}/bindings`, {
      method: "POST", token: ctx.token, body: { phoneMasked: p },
    });
    expect(res.status).toBe(200);
    expect(res.json["ok"]).toBe(true);
    const data = asRecord(res.json["data"]);
    expect(data).toMatchObject({ supplierId: ctx.supplierId, memberCreated: true, rebound: false });

    const members = await memberOf(ctx.tenantId, p);
    expect(members).toHaveLength(1);
    expect(members[0]?.role_codes).toContain("supplier");
    expect(members[0]?.supplier_id).toBe(ctx.supplierId);

    const again = await api(base(), `/v1/admin/suppliers/${ctx.supplierId}/bindings`, {
      method: "POST", token: ctx.token, body: { phoneMasked: p },
    });
    expect(again.status).toBe(200);
    expect(asRecord(again.json["data"])).toMatchObject({ memberCreated: false, rebound: true });
    expect(await memberOf(ctx.tenantId, p)).toHaveLength(1);
    expect((await auditRows(ctx)).map((r) => r.action)).toContain("POST:BindingController.bind");
  });

  it("既有 supplier 成员绑定成功；已绑他商 409；角色不符 409", async () => {
    const ctx = await setupRecon();
    const other = await makeSupplier(ctx.tenantId);
    const p = phone();
    await tenantTx(ctx.tenantId, async (tx) => {
      await tx.$queryRaw`INSERT INTO member (id, tenant_id, user_id, phone_masked, role_codes, status)
        VALUES (${randomUUID()}::uuid, ${ctx.tenantId}::uuid, ${randomUUID()}::uuid, ${p}, string_to_array('supplier', ','), 'ACTIVE')`;
    });

    const ok = await api(base(), `/v1/admin/suppliers/${ctx.supplierId}/bindings`, { method: "POST", token: ctx.token, body: { phoneMasked: p } });
    expect(ok.status).toBe(200);
    expect(asRecord(ok.json["data"])).toMatchObject({ memberCreated: false });

    const conflict = await api(base(), `/v1/admin/suppliers/${other}/bindings`, { method: "POST", token: ctx.token, body: { phoneMasked: p } });
    expect(conflict.status).toBe(409);
    expect(asRecord(conflict.json["detail"])).toMatchObject({ reason: "SUPPLIER_ALREADY_BOUND" });

    const fp = phone();
    await tenantTx(ctx.tenantId, async (tx) => {
      await tx.$queryRaw`INSERT INTO member (id, tenant_id, user_id, phone_masked, role_codes, status)
        VALUES (${randomUUID()}::uuid, ${ctx.tenantId}::uuid, ${randomUUID()}::uuid, ${fp}, string_to_array('factory_admin', ','), 'ACTIVE')`;
    });
    const role = await api(base(), `/v1/admin/suppliers/${ctx.supplierId}/bindings`, { method: "POST", token: ctx.token, body: { phoneMasked: fp } });
    expect(role.status).toBe(409);
    expect(asRecord(role.json["detail"])).toMatchObject({ reason: "MEMBER_NOT_SUPPLIER_ROLE" });
  });
});

describe("W5 解绑与跨租户（真实 PG）", () => {
  it("解绑成功并清空 supplier_id；解绑后可重绑同一家", async () => {
    const ctx = await setupRecon();
    const p = phone();
    const ok = await api(base(), `/v1/admin/suppliers/${ctx.supplierId}/bindings`, { method: "POST", token: ctx.token, body: { phoneMasked: p } });
    expect(ok.status).toBe(200);
    const userId = String(asRecord(ok.json["data"])["userId"]);

    const unbind = await api(base(), `/v1/admin/suppliers/${ctx.supplierId}/bindings/${userId}`, { method: "DELETE", token: ctx.token });
    expect(unbind.status).toBe(200);
    expect((await memberOf(ctx.tenantId, p))[0]?.supplier_id).toBeNull();

    const rebind = await api(base(), `/v1/admin/suppliers/${ctx.supplierId}/bindings`, { method: "POST", token: ctx.token, body: { phoneMasked: p } });
    expect(rebind.status).toBe(200);
    expect(asRecord(rebind.json["data"])).toMatchObject({ userId, rebound: false });
  });

  it("解绑未知成员 / 未绑定该供应商 → 404；供应商不存在（跨租户）→ 404 + CROSS_TENANT_WRITE", async () => {
    const a = await setupRecon();
    const b = await setupRecon();
    const cross = await api(base(), `/v1/admin/suppliers/${a.supplierId}/bindings`, { method: "POST", token: b.token, body: { phoneMasked: phone() } });
    expect(cross.status).toBe(404);
    expect(cross.json["code"]).toBe("RESOURCE_NOT_FOUND");
    expect((await auditRows(b)).map((r) => r.action)).toContain("CROSS_TENANT_WRITE");

    const userId = randomUUID();
    const missing = await api(base(), `/v1/admin/suppliers/${a.supplierId}/bindings/${userId}`, { method: "DELETE", token: a.token });
    expect(missing.status).toBe(404);
    expect(await auditRows(a)).toHaveLength(0);
  });
});

describe("W5 me 扩展与会话绑定收紧（真实 PG）", () => {
  it("me：绑定 supplier 返回 supplierBinding，factory 为 null", async () => {
    const ctx = await setupRecon();
    const supplier = await boundSupplierTicket(ctx.tenantId, ctx.supplierId);
    const supMe = await api(base(), "/v1/auth/me", { token: supplier });
    expect(supMe.status).toBe(200);
    expect(asRecord(supMe.json["data"])["supplierBinding"]).toMatchObject({ supplierId: ctx.supplierId });

    const facMe = await api(base(), "/v1/auth/me", { token: ctx.token });
    expect(asRecord(facMe.json["data"])["supplierBinding"]).toBeNull();
  });

  it("supplier 会话传他人 supplierId 被忽略；未绑定 403 SUPPLIER_NOT_BOUND；report.pdf 403（无 recon.export）", async () => {
    const ctx = await setupRecon();
    await seedBasic(ctx);
    const runId = String(asRecord((await postRun(base(), ctx)).json["data"])["runId"]);
    const supplier = await boundSupplierTicket(ctx.tenantId, ctx.supplierId);
    const foreign = randomUUID();
    const scoped = await api(base(), `/v1/recon/diffs?supplierId=${foreign}&period=${PERIOD}`, { token: supplier });
    expect(scoped.status).toBe(200);
    const summary = await api(base(), `/v1/recon/summary?supplierId=${foreign}&period=${PERIOD}`, { token: supplier });
    expect(summary.status).toBe(200);
    expect(asRecord(summary.json["data"])["supplierId"]).toBe(ctx.supplierId);

    const unbound = ticketFor(ctx.tenantId, [RoleCode.SUPPLIER]);
    const denied = await api(base(), `/v1/recon/diffs?supplierId=${ctx.supplierId}&period=${PERIOD}`, { token: unbound });
    expect(denied.status).toBe(403);
    expect(asRecord(denied.json["detail"])).toMatchObject({ reason: "SUPPLIER_NOT_BOUND" });

    // report.pdf 需 recon.export（supplier 未授）：绑定与否都 403；服务层 scope 参数为纵深防御
    const other = await makeSupplier(ctx.tenantId);
    const supB = await boundSupplierTicket(ctx.tenantId, other);
    const pdf = await fetch(`${base()}/v1/recon/runs/${runId}/report.pdf`, { headers: { authorization: `Bearer ${supB}` } });
    expect(pdf.status).toBe(403);
    expect(asRecord(await pdf.json())["code"]).toBe("PERM_DENIED");
  });
});

describe("W5 绑定 RLS（真实 PG）", () => {
  it("无租户变量直查 member / supplier 0 行", async () => {
    const ctx = await setupRecon();
    await boundSupplierTicket(ctx.tenantId, ctx.supplierId);
    const rawMember = await db().$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM member`;
    const rawSupplier = await db().$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM supplier`;
    expect(Number(rawMember[0]?.n)).toBe(0);
    expect(Number(rawSupplier[0]?.n)).toBe(0);
  });
});
