// apps/api/test/rls/w6-dispute.test.ts —— W6 步骤 2 建单联动（真实 PG）：同事务 / 并发幂等 / 回填 / 唯一索引 / RLS
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, assertRealPostgres, boundSupplierTicket, db, startServer, type TestServer } from "./helpers.js";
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

interface Fixture {
  ctx: Ctx;
  supplier: string;
}

async function withData(): Promise<Fixture> {
  const ctx = await setupRecon();
  await seedBasic(ctx);
  expect((await postRun(base(), ctx)).status).toBe(200);
  return { ctx, supplier: await boundSupplierTicket(ctx.tenantId, ctx.supplierId) };
}

function diffsOf(token: string): Promise<Array<Record<string, unknown>>> {
  return api(base(), `/v1/recon/diffs?period=${PERIOD}&pageSize=200`, { token }).then((res) => {
    expect(res.status).toBe(200);
    return listOf(asRecord(res.json["data"])["items"]);
  });
}

function respond(token: string, diffId: string, body: unknown) {
  return api(base(), `/v1/recon/diffs/${diffId}/respond`, { method: "POST", token, body });
}

interface DisputeDbRow {
  id: string;
  tenant_id: string;
  diff_id: string;
  supplier_id: string;
  status: string;
  evidence_refs: string[];
  opened_by: string | null;
  reason: string | null;
  escalate_at: Date | null;
  created_at: Date;
}

async function disputeRows(ctx: Ctx): Promise<DisputeDbRow[]> {
  return tenantTx(ctx.tenantId, (tx) =>
    tx.$queryRaw<DisputeDbRow[]>`SELECT id::text, tenant_id::text, diff_id::text, supplier_id::text,
      status::text, evidence_refs, opened_by::text, reason, escalate_at, created_at
      FROM dispute ORDER BY created_at ASC, id ASC`,
  );
}

async function memberUserId(ctx: Ctx): Promise<string> {
  const rows = await tenantTx(ctx.tenantId, (tx) =>
    tx.$queryRaw<Array<{ user_id: string }>>`SELECT user_id::text AS user_id FROM member
      WHERE supplier_id = ${ctx.supplierId}::uuid`,
  );
  return rows[0]?.user_id ?? "";
}

/** 重放迁移中的存量 DISPUTED 回填 SQL（幂等，不覆盖既有争议单）。 */
async function replayBackfill(ctx: Ctx): Promise<void> {
  await tenantTx(ctx.tenantId, async (tx) => {
    await tx.$queryRaw`
      INSERT INTO "dispute" ("id", "tenant_id", "diff_id", "supplier_id", "opened_by", "reason", "status", "escalate_at", "created_at", "updated_at")
      SELECT gen_random_uuid(), d."tenant_id", d."id", d."supplier_id", d."responded_by", d."respond_remark",
             'OPEN'::"DisputeStatus", COALESCE(d."responded_at", d."created_at") + interval '72 hours',
             COALESCE(d."responded_at", d."created_at"), COALESCE(d."responded_at", d."created_at")
      FROM "recon_diff" d
      WHERE d."status" = 'DISPUTED'
      ON CONFLICT ("tenant_id", "diff_id") DO NOTHING`;
  });
}

describe("W6 建单联动（真实 PG）", () => {
  it("W5 DISPUTE 同事务建单：diff=DISPUTED、dispute=OPEN、escalate_at≈+72h、响应体不变、审计链通过", async () => {
    const { ctx, supplier } = await withData();
    const diffId = String((await diffsOf(supplier))[0]?.["diffId"]);

    const before = Date.now();
    const res = await respond(supplier, diffId, { action: "DISPUTE", remark: "  当日未排班  " });
    const after = Date.now();
    expect(res.status).toBe(200);
    const data = asRecord(res.json["data"]);
    expect(typeof data["respondedAt"]).toBe("string");
    expect(data).toMatchObject({ diffId, status: "DISPUTED", respondRemark: "当日未排班" });
    expect(Object.keys(data).sort()).toEqual(["diffId", "respondRemark", "respondedAt", "status"]);

    const rows = await disputeRows(ctx);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenant_id: ctx.tenantId,
      diff_id: diffId,
      supplier_id: ctx.supplierId,
      status: "OPEN",
      evidence_refs: [],
      opened_by: await memberUserId(ctx),
      reason: "当日未排班",
    });
    const escalateMs = rows[0]?.escalate_at?.getTime() ?? 0;
    expect(escalateMs - before).toBeGreaterThanOrEqual(72 * 3_600_000 - 5000);
    expect(escalateMs - after).toBeLessThanOrEqual(72 * 3_600_000 + 5000);
    expect(await chainOk(ctx.tenantId)).toBe(true);
  });

  it("ACCEPT 不建单；并发重复 DISPUTE 仅一条成功", async () => {
    const { ctx, supplier } = await withData();
    const items = await diffsOf(supplier);
    const acceptId = String(items[0]?.["diffId"]);
    const disputeId = String(items[1]?.["diffId"]);

    expect((await respond(supplier, acceptId, { action: "ACCEPT" })).status).toBe(200);
    expect(await disputeRows(ctx)).toHaveLength(0);

    const pair = await Promise.all([
      respond(supplier, disputeId, { action: "DISPUTE", remark: "同时发起" }),
      respond(supplier, disputeId, { action: "DISPUTE", remark: "同时发起" }),
    ]);
    expect(pair.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(pair.find((r) => r.status === 409)?.json["code"]).toBe("STATE_TRANSITION_ILLEGAL");
    expect(await disputeRows(ctx)).toHaveLength(1);
  });

});

describe("W6 回填与唯一索引（真实 PG）", () => {
  it("回填 INSERT ON CONFLICT DO NOTHING 幂等，ux_dispute_tenant_diff 阻止重复", async () => {
    const { ctx, supplier } = await withData();
    const diffId = String((await diffsOf(supplier))[0]?.["diffId"]);
    expect((await respond(supplier, diffId, { action: "DISPUTE", remark: "首单" })).status).toBe(200);

    await replayBackfill(ctx);
    await replayBackfill(ctx);
    const rows = await disputeRows(ctx);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.["reason"]).toBe("首单");

    let conflict = false;
    try {
      await tenantTx(ctx.tenantId, async (tx) => {
        await tx.$queryRaw`
          INSERT INTO "dispute" ("id", "tenant_id", "diff_id", "supplier_id", "status", "created_at", "updated_at")
          VALUES (gen_random_uuid(), ${ctx.tenantId}::uuid, ${diffId}::uuid, ${ctx.supplierId}::uuid,
                  'OPEN'::"DisputeStatus", now(), now())`;
      });
    } catch {
      conflict = true;
    }
    expect(conflict).toBe(true);
  });
});

describe("W6 争议表 RLS（真实 PG）", () => {
  it("无租户变量 0 行；dispute 与 dispute_evidence 均受 p_tenant_isolation 约束", async () => {
    const { ctx, supplier } = await withData();
    const diffId = String((await diffsOf(supplier))[0]?.["diffId"]);
    expect((await respond(supplier, diffId, { action: "DISPUTE", remark: "RLS 核对" })).status).toBe(200);

    const rawDispute = await db().$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM dispute`;
    const rawEvidence = await db().$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM dispute_evidence`;
    expect(Number(rawDispute[0]?.n)).toBe(0);
    expect(Number(rawEvidence[0]?.n)).toBe(0);

    const policies = await db().$queryRaw<Array<{ relname: string; policy: string; force: boolean }>>`
      SELECT c.relname, p.policyname AS policy, c.relforcerowsecurity AS force
      FROM pg_class c JOIN pg_policies p ON p.tablename = c.relname
      WHERE c.relname IN ('dispute', 'dispute_evidence') AND p.policyname = 'p_tenant_isolation'
      ORDER BY c.relname`;
    expect(policies).toHaveLength(2);
    expect(policies.every((p) => p.force)).toBe(true);
    expect(await chainOk(ctx.tenantId)).toBe(true);
  });
});
