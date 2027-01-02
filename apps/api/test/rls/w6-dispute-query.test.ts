// apps/api/test/rls/w6-dispute-query.test.ts —— W6 步骤 4 真实 PG：争议列表/详情/签名 URL、绑定收紧与 EXPORT 审计
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RoleCode } from "@wl/shared";
import {
  api, assertRealPostgres, boundSupplierTicket, db, startServer, ticketFor, type TestServer,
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

interface QueryFixture {
  ctx: Ctx;
  supplier: string;
  disputeId: string;
  diffId: string;
}

async function openDispute(): Promise<QueryFixture> {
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

interface EvidenceRow {
  id: string;
  object_key: string;
}

async function uploadEvidence(token: string, disputeId: string): Promise<number> {
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(PDF)], { type: "application/pdf" }), "evidence.bin");
  const res = await fetch(`${base()}/v1/disputes/${disputeId}/evidence`, {
    method: "POST", headers: { authorization: `Bearer ${token}` }, body: form,
  });
  return res.status;
}

async function evidenceRows(ctx: Ctx): Promise<EvidenceRow[]> {
  return tenantTx(ctx.tenantId, (tx) => tx.$queryRaw<EvidenceRow[]>`
    SELECT id::text, object_key FROM dispute_evidence ORDER BY created_at ASC`);
}

async function uploadAndId(fx: QueryFixture): Promise<string> {
  expect(await uploadEvidence(fx.supplier, fx.disputeId)).toBe(200);
  const rows = await evidenceRows(fx.ctx);
  return rows[0]?.id ?? "";
}

async function addSupplier(ctx: Ctx, name: string): Promise<string> {
  const id = randomUUID();
  await tenantTx(ctx.tenantId, async (tx) => {
    await tx.$queryRaw`INSERT INTO supplier (id, tenant_id, name, credit_code)
      VALUES (${id}::uuid, ${ctx.tenantId}::uuid, ${name}, ${randomUUID()})`;
  });
  return id;
}

interface AuditRow {
  action: string;
  resource_type: string;
  resource_id: string;
  actor_id: string;
}

async function auditRows(tenantId: string): Promise<AuditRow[]> {
  return tenantTx(tenantId, (tx) => tx.$queryRaw<AuditRow[]>`
    SELECT action, resource_type, resource_id, actor_id::text FROM audit_log
    WHERE action = 'EXPORT:DisputeController.evidenceUrl'`);
}

describe("W6 争议列表（真实 PG）", () => {
  it("分页信封 + diff 摘要 + 不暴露存储 key；status/period/diffId/supplierId 过滤生效", async () => {
    const fx = await openDispute();
    expect(await uploadEvidence(fx.supplier, fx.disputeId)).toBe(200);
    const admin = ticketFor(fx.ctx.tenantId, [RoleCode.FACTORY_ADMIN]);
    const list = await api(base(), `/v1/disputes?period=${PERIOD}`, { token: admin });
    expect(list.status).toBe(200);
    const data = asRecord(list.json["data"]);
    expect(data).toMatchObject({ total: 1, page: 1, pageSize: 50 });
    const item = listOf(data["items"])[0] ?? {};
    expect(item).toMatchObject({ disputeId: fx.disputeId, supplierId: fx.ctx.supplierId, status: "EVIDENCE", evidenceCount: 1 });
    const diff = asRecord(item["diff"]);
    expect(diff).toMatchObject({ diffId: fx.diffId, diffStatus: "DISPUTED" });
    expect(typeof diff["ruleCode"]).toBe("string");
    expect(typeof diff["amountDeltaCents"]).toBe("number");
    expect(String(diff["workDate"])).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(JSON.stringify(list.json)).not.toContain("tenants/");
    expect(JSON.stringify(list.json)).not.toContain("objectKey");

    const filters: Array<[string, number]> = [
      [`?diffId=${fx.diffId}`, 1],
      ["?status=CLOSED", 0],
      ["?period=2026-04", 0],
      [`?supplierId=${randomUUID()}`, 0],
    ];
    for (const [qs, total] of filters) {
      expect(asRecord((await api(base(), `/v1/disputes${qs}`, { token: admin })).json["data"])["total"]).toBe(total);
    }
    const page2 = await api(base(), `/v1/disputes?period=${PERIOD}&page=2&pageSize=1`, { token: admin });
    expect(asRecord(page2.json["data"])).toMatchObject({ total: 1, page: 2, pageSize: 1 });
    expect(listOf(asRecord(page2.json["data"])["items"])).toHaveLength(0);
    expect((await api(base(), "/v1/disputes?status=NOPE", { token: admin })).status).toBe(422);
  });
});

describe("W6 争议详情与隔离（真实 PG）", () => {
  it("工厂/绑定供应商/operator 可见；individual 403；他商 404；未绑定 403 SUPPLIER_NOT_BOUND", async () => {
    const fx = await openDispute();
    const evidenceId = await uploadAndId(fx);
    const admin = ticketFor(fx.ctx.tenantId, [RoleCode.FACTORY_ADMIN]);
    const detail = await api(base(), `/v1/disputes/${fx.disputeId}`, { token: admin });
    expect(detail.status).toBe(200);
    const d = asRecord(detail.json["data"]);
    expect(asRecord(d["dispute"])).toMatchObject({ disputeId: fx.disputeId, status: "EVIDENCE", evidenceCount: 1 });
    expect(asRecord(d["diff"])).toMatchObject({ diffId: fx.diffId, diffStatus: "DISPUTED" });
    const evidence = listOf(d["evidence"]);
    expect(evidence).toHaveLength(1);
    expect(Object.keys(evidence[0] ?? {}).sort()).toEqual(["contentType", "createdAt", "evidenceId", "sizeBytes"]);
    expect(JSON.stringify(detail.json)).not.toContain("tenants/");

    for (const token of [fx.supplier, ticketFor(fx.ctx.tenantId, [RoleCode.OPERATOR])]) {
      expect((await api(base(), `/v1/disputes/${fx.disputeId}`, { token })).status).toBe(200);
    }
    expect((await api(base(), `/v1/disputes/${fx.disputeId}`, { token: ticketFor(fx.ctx.tenantId, [RoleCode.INDIVIDUAL]) })).status).toBe(403);

    const otherSupplierId = await addSupplier(fx.ctx, "他商");
    const other = await boundSupplierTicket(fx.ctx.tenantId, otherSupplierId);
    expect((await api(base(), `/v1/disputes/${fx.disputeId}`, { token: other })).status).toBe(404);
    expect((await api(base(), `/v1/disputes/${fx.disputeId}/evidence/${evidenceId}/url`, { token: other })).status).toBe(404);
    expect(asRecord((await api(base(), "/v1/disputes", { token: other })).json["data"])["total"]).toBe(0);

    const notBound = ticketFor(fx.ctx.tenantId, [RoleCode.SUPPLIER]);
    const paths = ["/v1/disputes", `/v1/disputes/${fx.disputeId}`, `/v1/disputes/${fx.disputeId}/evidence/${evidenceId}/url`];
    for (const path of paths) {
      const res = await api(base(), path, { token: notBound });
      expect(res.status).toBe(403);
      expect(asRecord(res.json["detail"])["reason"]).toBe("SUPPLIER_NOT_BOUND");
    }
    // supplier 传他人 supplierId 被忽略（不读入参，仍只见本商）
    const forged = await api(base(), `/v1/disputes?supplierId=${otherSupplierId}`, { token: fx.supplier });
    expect(asRecord(forged.json["data"])["total"]).toBe(1);
    expect((await api(base(), `/v1/disputes/${randomUUID()}`, { token: admin })).status).toBe(404);
  });
});

describe("W6 证据签名 URL（真实 PG）", () => {
  it("TTL 600s；签发写 EXPORT:DisputeController.evidenceUrl（actor=发起人）；缺证据 404 不留痕", async () => {
    const fx = await openDispute();
    const evidenceId = await uploadAndId(fx);
    const url = `/v1/disputes/${fx.disputeId}/evidence/${evidenceId}/url`;
    const before = Date.now();
    const res = await api(base(), url, { token: fx.supplier });
    const after = Date.now();
    expect(res.status).toBe(200);
    const data = asRecord(res.json["data"]);
    expect(Object.keys(data).sort()).toEqual(["expiresAt", "url"]);
    expect(typeof data["url"]).toBe("string");
    const exp = Date.parse(String(data["expiresAt"]));
    expect(exp).toBeGreaterThanOrEqual(before + 590_000);
    expect(exp).toBeLessThanOrEqual(after + 610_000);

    const audits = await auditRows(fx.ctx.tenantId);
    expect(audits).toHaveLength(1);
    expect(audits[0]?.resource_type).toBe("DisputeController");
    expect(audits[0]?.resource_id).toMatch(/^[0-9a-f-]{36}$/);
    const member = await tenantTx(fx.ctx.tenantId, (tx) => tx.$queryRaw<Array<{ user_id: string }>>`
      SELECT user_id::text FROM member WHERE supplier_id = ${fx.ctx.supplierId}::uuid`);
    expect(audits[0]?.actor_id).toBe(member[0]?.user_id);

    const admin = ticketFor(fx.ctx.tenantId, [RoleCode.FACTORY_ADMIN]);
    expect((await api(base(), url, { token: admin })).status).toBe(200);
    expect((await api(base(), `/v1/disputes/${fx.disputeId}/evidence/${randomUUID()}/url`, { token: fx.supplier })).status).toBe(404);
    expect(await auditRows(fx.ctx.tenantId)).toHaveLength(2);
    expect(await chainOk(fx.ctx.tenantId)).toBe(true);
  });
});
