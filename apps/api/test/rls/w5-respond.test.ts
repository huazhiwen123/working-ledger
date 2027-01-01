// apps/api/test/rls/w5-respond.test.ts —— W5 差异响应端到端（真实 PG）：状态流转 / 批量原子 / 越权 / D6 历史标记 / RLS
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RoleCode } from "@wl/shared";
import { api, assertRealPostgres, boundSupplierTicket, db, startServer, ticketFor, type TestServer } from "./helpers.js";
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

function diffsOf(token: string, query = ""): Promise<Array<Record<string, unknown>>> {
  return api(base(), `/v1/recon/diffs?period=${PERIOD}&pageSize=200${query}`, { token }).then((res) => {
    expect(res.status).toBe(200);
    return listOf(asRecord(res.json["data"])["items"]);
  });
}

function respond(token: string, diffId: string, body: unknown) {
  return api(base(), `/v1/recon/diffs/${diffId}/respond`, { method: "POST", token, body });
}

function respondBatch(token: string, body: unknown) {
  return api(base(), "/v1/recon/diffs/respond-batch", { method: "POST", token, body });
}

interface DiffDbRow {
  status: string;
  responded_by: string | null;
  responded_at: Date | null;
  respond_remark: string | null;
}

async function diffRow(ctx: Ctx, diffId: string): Promise<DiffDbRow | undefined> {
  const rows = await tenantTx(ctx.tenantId, (tx) =>
    tx.$queryRaw<DiffDbRow[]>`SELECT status::text AS status, responded_by, responded_at, respond_remark
      FROM recon_diff WHERE id = ${diffId}::uuid`,
  );
  return rows[0];
}

async function memberUserId(ctx: Ctx): Promise<string> {
  const rows = await tenantTx(ctx.tenantId, (tx) =>
    tx.$queryRaw<Array<{ user_id: string }>>`SELECT user_id::text AS user_id FROM member
      WHERE supplier_id = ${ctx.supplierId}::uuid`,
  );
  return rows[0]?.user_id ?? "";
}

async function actionsOf(ctx: Ctx): Promise<string[]> {
  const rows = await tenantTx(ctx.tenantId, (tx) =>
    tx.$queryRaw<Array<{ action: string }>>`SELECT action FROM audit_log ORDER BY created_at ASC, id ASC`,
  );
  return rows.map((r) => r.action);
}

describe("W5 差异响应状态流转（真实 PG）", () => {
  it("ACCEPT：OPEN→ACCEPTED，responded_by=member.user_id / 时间落库 / 审计留痕 / 链通过；再响应 409", async () => {
    const { ctx, supplier } = await withData();
    const items = await diffsOf(supplier);
    expect(items).toHaveLength(8);
    expect(items[0]).toMatchObject({ status: "OPEN", respondedAt: null, respondRemark: null, historyResponded: false });
    const diffId = String(items[0]?.["diffId"]);

    const res = await respond(supplier, diffId, { action: "ACCEPT" });
    expect(res.status).toBe(200);
    const data = asRecord(res.json["data"]);
    expect(data).toMatchObject({ diffId, status: "ACCEPTED", respondRemark: null });
    expect(typeof data["respondedAt"]).toBe("string");

    const row = await diffRow(ctx, diffId);
    expect(row?.status).toBe("ACCEPTED");
    expect(row?.responded_by).toBe(await memberUserId(ctx));
    expect(row?.responded_at).not.toBeNull();
    expect(row?.respond_remark).toBeNull();
    expect(await actionsOf(ctx)).toContain("POST:ReconController.respond");
    expect(await chainOk(ctx.tenantId)).toBe(true);

    const again = await respond(supplier, diffId, { action: "ACCEPT" });
    expect(again.status).toBe(409);
    expect(again.json["code"]).toBe("STATE_TRANSITION_ILLEGAL");
    expect(asRecord(again.json["detail"])).toMatchObject({ reason: "DIFF_NOT_OPEN", status: "ACCEPTED" });

    const accepted = await diffsOf(supplier, "&status=ACCEPTED");
    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({ diffId, status: "ACCEPTED", respondRemark: null });
  });

  it("DISPUTE：缺备注 422 REMARK_REQUIRED；带备注→DISPUTED 并留痕；再响应 409 不覆盖原备注", async () => {
    const { ctx, supplier } = await withData();
    const items = await diffsOf(supplier);
    const diffId = String(items[0]?.["diffId"]);

    const missing = await respond(supplier, diffId, { action: "DISPUTE" });
    expect(missing.status).toBe(422);
    expect(missing.json["code"]).toBe("VALIDATION_FAILED");
    expect(asRecord(missing.json["detail"])).toMatchObject({ reason: "REMARK_REQUIRED" });
    expect((await diffRow(ctx, diffId))?.status).toBe("OPEN");

    const ok = await respond(supplier, diffId, { action: "DISPUTE", remark: "  当日未排班  " });
    expect(ok.status).toBe(200);
    expect(asRecord(ok.json["data"])).toMatchObject({ diffId, status: "DISPUTED", respondRemark: "当日未排班" });
    expect(await diffRow(ctx, diffId)).toMatchObject({ status: "DISPUTED", respond_remark: "当日未排班" });

    const again = await respond(supplier, diffId, { action: "ACCEPT" });
    expect(again.status).toBe(409);
    expect(await diffRow(ctx, diffId)).toMatchObject({ status: "DISPUTED", respond_remark: "当日未排班" });
  });
});

describe("W5 差异响应批量原子（真实 PG）", () => {
  it("批量含已响应条 → 409 整批回滚；全 OPEN 批量 → 200 accepted 且全部 ACCEPTED", async () => {
    const { ctx, supplier } = await withData();
    const items = await diffsOf(supplier);
    const ids = items.slice(0, 3).map((i) => String(i["diffId"]));
    expect((await respond(supplier, ids[0] as string, { action: "ACCEPT" })).status).toBe(200);

    const partial = await respondBatch(supplier, { diffIds: ids, action: "ACCEPT" });
    expect(partial.status).toBe(409);
    expect(partial.json["code"]).toBe("STATE_TRANSITION_ILLEGAL");
    expect(asRecord(partial.json["detail"])).toMatchObject({
      reason: "DIFF_NOT_OPEN",
      failed: [{ diffId: ids[0], status: "ACCEPTED" }],
    });
    expect((await diffRow(ctx, ids[1] as string))?.status).toBe("OPEN");
    expect((await diffRow(ctx, ids[2] as string))?.status).toBe("OPEN");

    const ok = await respondBatch(supplier, { diffIds: ids.slice(1), action: "ACCEPT", remark: "整批确认" });
    expect(ok.status).toBe(200);
    expect(asRecord(ok.json["data"])).toEqual({ accepted: 2, failed: [] });
    for (const id of ids.slice(1)) {
      expect(await diffRow(ctx, id)).toMatchObject({ status: "ACCEPTED", respond_remark: "整批确认" });
    }
    expect(await actionsOf(ctx)).toContain("POST:ReconController.respondBatch");
  });
});

describe("W5 差异响应越权、权限与 RLS（真实 PG）", () => {
  it("跨供应商 404 + CROSS_TENANT_WRITE；factory 403；未绑定 supplier 403；无租户变量 0 行", async () => {
    const { ctx, supplier } = await withData();
    const diffId = String((await diffsOf(supplier))[0]?.["diffId"]);
    const otherSupplier = randomUUID();
    await tenantTx(ctx.tenantId, (tx) =>
      tx.$queryRaw`INSERT INTO supplier (id, tenant_id, name, credit_code)
        VALUES (${otherSupplier}::uuid, ${ctx.tenantId}::uuid, 'W5 其他供应商', ${randomUUID()})`,
    );
    const otherTicket = await boundSupplierTicket(ctx.tenantId, otherSupplier);
    const cross = await respond(otherTicket, diffId, { action: "ACCEPT" });
    expect(cross.status).toBe(404);
    expect(cross.json["code"]).toBe("RESOURCE_NOT_FOUND");
    expect(await actionsOf(ctx)).toContain("CROSS_TENANT_WRITE");
    expect((await diffRow(ctx, diffId))?.status).toBe("OPEN");

    const factory = await respond(ctx.token, diffId, { action: "ACCEPT" });
    expect(factory.status).toBe(403);
    expect(factory.json["code"]).toBe("PERM_DENIED");

    const unbound = await respond(ticketFor(ctx.tenantId, [RoleCode.SUPPLIER]), diffId, { action: "ACCEPT" });
    expect(unbound.status).toBe(403);
    expect(asRecord(unbound.json["detail"])).toMatchObject({ reason: "SUPPLIER_NOT_BOUND" });

    const raw = await db().$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM recon_diff`;
    expect(Number(raw[0]?.n)).toBe(0);
  });

  it("重跑后 D6：新 run 差异仍 OPEN 且同键标 historyResponded；旧 run 差异响应 404", async () => {
    const { ctx, supplier } = await withData();
    const firstItems = await diffsOf(supplier);
    const accepted = firstItems[0];
    const diffId = String(accepted?.["diffId"]);
    expect((await respond(supplier, diffId, { action: "ACCEPT" })).status).toBe(200);

    expect((await postRun(base(), ctx)).status).toBe(200);
    const secondItems = await diffsOf(supplier);
    expect(secondItems).toHaveLength(8);
    const keyOf = (i: Record<string, unknown> | undefined) =>
      [i?.["ruleCode"], i?.["workDate"], i?.["workerMasked"], i?.["idLast4"], i?.["amountDeltaCents"]].join("|");
    const sameKey = secondItems.find((i) => keyOf(i) === keyOf(accepted));
    expect(sameKey).toMatchObject({ status: "OPEN", historyResponded: true });
    expect(secondItems.filter((i) => i["historyResponded"] === true)).toHaveLength(1);

    const old = await respond(supplier, diffId, { action: "ACCEPT" });
    expect(old.status).toBe(404);
    expect((await diffRow(ctx, diffId))?.status).toBe("ACCEPTED");
  });
});
