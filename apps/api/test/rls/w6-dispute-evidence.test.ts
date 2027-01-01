// apps/api/test/rls/w6-dispute-evidence.test.ts —— W6 步骤 3 真实 PG：证据上传、幂等、条数、非法跃迁与越权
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
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

interface EvidenceFixture {
  ctx: Ctx;
  supplier: string;
  disputeId: string;
  diffId: string;
}

async function openDispute(): Promise<EvidenceFixture> {
  const ctx = await setupRecon();
  await seedBasic(ctx);
  expect((await postRun(base(), ctx)).status).toBe(200);
  const supplier = await boundSupplierTicket(ctx.tenantId, ctx.supplierId);
  const diffs = listOf(asRecord((await api(base(), `/v1/recon/diffs?period=${PERIOD}&pageSize=200`, { token: supplier })).json["data"])["items"]);
  const diffId = String(diffs[0]?.["diffId"]);
  expect((await api(base(), `/v1/recon/diffs/${diffId}/respond`, {
    method: "POST", token: supplier, body: { action: "DISPUTE", remark: "当日未排班" },
  })).status).toBe(200);
  const rows = await tenantTx(
    ctx.tenantId,
    (tx) => tx.$queryRaw<Array<{ id: string }>>`SELECT id::text FROM dispute`,
  );
  return { ctx, supplier, disputeId: rows[0]?.id ?? "", diffId };
}

async function upload(
  token: string,
  disputeId: string,
  input: { buffer: Buffer; contentType: string; remark?: string },
): Promise<{ status: number; json: Record<string, unknown> }> {
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(input.buffer)], { type: input.contentType }), "evidence.bin");
  if (input.remark !== undefined) form.set("remark", input.remark);
  const res = await fetch(`${base()}/v1/disputes/${disputeId}/evidence`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  const parsed: unknown = await res.json();
  return { status: res.status, json: typeof parsed === "object" && parsed !== null ? { ...parsed } : {} };
}

interface EvidenceDbRow {
  id: string;
  dispute_id: string;
  object_key: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
}

async function evidenceRows(ctx: Ctx): Promise<EvidenceDbRow[]> {
  return tenantTx(
    ctx.tenantId,
    (tx) => tx.$queryRaw<EvidenceDbRow[]>`SELECT id::text, dispute_id::text, object_key, content_type, size_bytes, sha256
      FROM dispute_evidence ORDER BY created_at ASC`,
  );
}

async function disputeState(ctx: Ctx, disputeId: string): Promise<{ status: string; evidence_refs: string[] }> {
  const rows = await tenantTx(
    ctx.tenantId,
    (tx) => tx.$queryRaw<Array<{ status: string; evidence_refs: string[] }>>`
      SELECT status::text, evidence_refs FROM dispute WHERE id = ${disputeId}::uuid`,
  );
  return rows[0] ?? { status: "", evidence_refs: [] };
}

describe("W6 证据上传（真实 PG）", () => {
  it("OPEN→EVIDENCE + 同 sha 幂等 + 追加 PNG 自环；evidence_refs 与审计链一致", async () => {
    const { ctx, supplier, disputeId } = await openDispute();
    const first = await upload(supplier, disputeId, { buffer: PDF, contentType: "application/pdf", remark: "排班截图" });
    expect(first.status).toBe(200);
    const data = asRecord(first.json["data"]);
    expect(data["status"]).toBe("EVIDENCE");
    expect(data["evidenceCount"]).toBe(1);
    expect(Object.keys(asRecord(data["evidence"])).sort()).toEqual(["contentType", "createdAt", "evidenceId", "sizeBytes"]);

    const rows = await evidenceRows(ctx);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.content_type).toBe("application/pdf");
    expect(rows[0]?.size_bytes).toBe(PDF.length);
    const sha = rows[0]?.sha256 ?? "";
    expect(rows[0]?.object_key).toMatch(new RegExp(`^tenants/${ctx.tenantId}/disputes/${disputeId}/${sha}\\.pdf$`));
    expect((await disputeState(ctx, disputeId)).evidence_refs).toEqual([rows[0]?.object_key]);

    const again = await upload(supplier, disputeId, { buffer: PDF, contentType: "application/pdf" });
    expect(again.status).toBe(200);
    expect(asRecord(again.json["data"])["evidenceCount"]).toBe(1);
    expect(await evidenceRows(ctx)).toHaveLength(1);

    const second = await upload(supplier, disputeId, { buffer: PNG, contentType: "image/png" });
    expect(second.status).toBe(200);
    expect(asRecord(second.json["data"])).toMatchObject({ status: "EVIDENCE", evidenceCount: 2 });
    expect(await evidenceRows(ctx)).toHaveLength(2);
    expect((await disputeState(ctx, disputeId)).evidence_refs).toHaveLength(2);
    expect(await chainOk(ctx.tenantId)).toBe(true);
  });

  it("空文件 / 魔数不符 / 超 5MB / remark PII 均拒绝且不落证据", async () => {
    const { ctx, supplier, disputeId } = await openDispute();
    const empty = await upload(supplier, disputeId, { buffer: Buffer.alloc(0), contentType: "application/pdf" });
    expect(empty.status).toBe(422);
    expect(asRecord(empty.json["detail"])["reason"]).toBe("EVIDENCE_FILE_REQUIRED");

    const fakePdf = await upload(supplier, disputeId, { buffer: JPEG_HEADER, contentType: "application/pdf" });
    expect(fakePdf.status).toBe(422);
    expect(asRecord(fakePdf.json["detail"])["reason"]).toBe("EVIDENCE_TYPE_INVALID");

    const huge = await upload(supplier, disputeId, {
      buffer: Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]), contentType: "application/pdf",
    });
    expect(huge.status).toBe(422);
    expect(asRecord(huge.json["detail"])["reason"]).toBe("EVIDENCE_TOO_LARGE");

    const pii = await upload(supplier, disputeId, {
      buffer: PDF, contentType: "application/pdf", remark: "身份证 110101199001011234",
    });
    expect(pii.status).toBe(400);
    expect(pii.json["code"]).toBe("PII_IN_PAYLOAD");
    expect(await evidenceRows(ctx)).toHaveLength(0);
  });
});

describe("W6 证据非法跃迁与条数（真实 PG）", () => {
  it("ESCALATED / CLOSED 拒绝举证，409 DISPUTE_TRANSITION_ILLEGAL", async () => {
    for (const status of ["ESCALATED", "CLOSED"]) {
      const { ctx, supplier, disputeId } = await openDispute();
      await tenantTx(ctx.tenantId, async (tx) => {
        await tx.$queryRaw`UPDATE dispute SET status = ${status}::"DisputeStatus", updated_at = now() WHERE id = ${disputeId}::uuid`;
      });
      const res = await upload(supplier, disputeId, { buffer: PDF, contentType: "application/pdf" });
      expect(res.status).toBe(409);
      expect(res.json["code"]).toBe("STATE_TRANSITION_ILLEGAL");
      expect(asRecord(res.json["detail"])).toMatchObject({ reason: "DISPUTE_TRANSITION_ILLEGAL", to: "EVIDENCE" });
      expect(await evidenceRows(ctx)).toHaveLength(0);
    }
  });

  it("单争议 10 条上限：第 11 条 422 EVIDENCE_LIMIT_EXCEEDED", async () => {
    const { ctx, supplier, disputeId } = await openDispute();
    await tenantTx(ctx.tenantId, async (tx) => {
      for (let i = 0; i < 10; i += 1) {
        await tx.$queryRaw`
          INSERT INTO dispute_evidence (id, tenant_id, dispute_id, uploaded_by, object_key, content_type, size_bytes, sha256)
          VALUES (gen_random_uuid(), ${ctx.tenantId}::uuid, ${disputeId}::uuid, gen_random_uuid(),
                  ${`tenants/${ctx.tenantId}/disputes/${disputeId}/seed-${String(i)}`}, 'application/pdf', 8, ${String(i).repeat(64)})`;
      }
    });
    const res = await upload(supplier, disputeId, { buffer: PDF, contentType: "application/pdf" });
    expect(res.status).toBe(422);
    expect(asRecord(res.json["detail"])["reason"]).toBe("EVIDENCE_LIMIT_EXCEEDED");
  });
});

describe("W6 证据权限与隔离（真实 PG）", () => {
  it("他商 404 + CROSS_TENANT_WRITE；未绑定 403；operator 403", async () => {
    const { ctx, disputeId } = await openDispute();
    const otherSupplierId = randomUUID();
    await tenantTx(ctx.tenantId, async (tx) => {
      await tx.$queryRaw`INSERT INTO supplier (id, tenant_id, name, credit_code)
        VALUES (${otherSupplierId}::uuid, ${ctx.tenantId}::uuid, '他商', ${randomUUID()})`;
    });
    const otherSupplier = await boundSupplierTicket(ctx.tenantId, otherSupplierId);
    const notBound = ticketFor(ctx.tenantId, [RoleCode.SUPPLIER]);
    const operator = ticketFor(ctx.tenantId, [RoleCode.OPERATOR]);

    expect((await upload(otherSupplier, disputeId, { buffer: PDF, contentType: "application/pdf" })).status).toBe(404);
    expect((await upload(notBound, disputeId, { buffer: PDF, contentType: "application/pdf" })).status).toBe(403);
    expect((await upload(operator, disputeId, { buffer: PDF, contentType: "application/pdf" })).status).toBe(403);

    const events = await tenantTx(
      ctx.tenantId,
      (tx) => tx.$queryRaw<Array<{ action: string }>>`SELECT action FROM audit_log WHERE action = 'CROSS_TENANT_WRITE'`,
    );
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(await chainOk(ctx.tenantId)).toBe(true);
    expect((await disputeState(ctx, disputeId)).status).toBe("OPEN");
  });
});
