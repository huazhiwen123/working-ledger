// apps/api/test/rls/w5-entry.test.ts —— W5 逐日申报端到端（真实 PG）：建档落库 / 幂等 / 校验 / 会话收紧 / RLS
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RoleCode } from "@wl/shared";
import { api, assertRealPostgres, boundSupplierTicket, db, startServer, ticketFor, type TestServer } from "./helpers.js";
import { asRecord, tenantTx } from "./w4-recon-db.js";
import { makeTenant } from "./helpers.js";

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

const ID_LAST4 = "1234";

async function setup(): Promise<{ tenantId: string; supplierId: string; token: string; supplier: string }> {
  const tenantId = await makeTenant("W5 逐日申报工厂");
  const supplierId = randomUUID();
  await tenantTx(tenantId, (tx) =>
    tx.$queryRaw`INSERT INTO supplier (id, tenant_id, name, credit_code)
      VALUES (${supplierId}::uuid, ${tenantId}::uuid, 'W5 逐日申报供应商', ${randomUUID()})`,
  );
  return { tenantId, supplierId, token: ticketFor(tenantId, [RoleCode.FACTORY_ADMIN]), supplier: supplierId };
}

interface EntryBody {
  workDate: string;
  worker: { name: string; idNo?: string };
  hoursHalfStep: number;
  rateCents: number;
}

function entryBody(overrides: Partial<EntryBody> = {}): EntryBody {
  return { workDate: "2026-01-05", worker: { name: "张三", idLast4: ID_LAST4 }, hoursHalfStep: 16, rateCents: 2000, ...overrides };
}

function submit(token: string, body: EntryBody) {
  return api(base(), "/v1/timesheet/entries", { method: "POST", token, body });
}

async function workerRowsOf(tenantId: string) {
  return tenantTx(tenantId, (tx) =>
    tx.$queryRaw<Array<{ name_masked: string; id_last4: string }>>`SELECT name_masked, id_last4 FROM worker`,
  );
}

async function itemRowsOf(tenantId: string) {
  return tenantTx(tenantId, (tx) =>
    tx.$queryRaw<Array<{ period: string; hours_half_step: number; amount_cents: string; source_import_id: string | null }>>`
      SELECT period, hours_half_step, amount_cents::text AS amount_cents, source_import_id FROM timesheet_item`,
  );
}

describe("W5 逐日申报落库与幂等（真实 PG）", () => {
  it("带身份证申报 → 工人自动建档、条目落库（人工来源 NULL）、审计留痕、响应无身份证原文", async () => {
    const ctx = await setup();
    const supplier = await boundSupplierTicket(ctx.tenantId, ctx.supplierId);
    const res = await submit(supplier, entryBody());
    expect(res.status).toBe(200);
    expect(res.json["ok"]).toBe(true);
    const data = asRecord(res.json["data"]);
    expect(data).toMatchObject({ amountCents: 16000, workDate: "2026-01-05", period: "2026-01", duplicate: false });
    expect(JSON.stringify(res.json)).not.toContain("1234张");

    const workers = await workerRowsOf(ctx.tenantId);
    expect(workers).toEqual([{ name_masked: "张*", id_last4: "1234" }]);
    const items = await itemRowsOf(ctx.tenantId);
    expect(items).toEqual([{ period: "2026-01", hours_half_step: 16, amount_cents: "16000", source_import_id: null }]);

    const audit = await tenantTx(ctx.tenantId, (tx) =>
      tx.$queryRaw<Array<{ action: string }>>`SELECT action FROM audit_log`,
    );
    expect(audit.map((r) => r.action)).toContain("POST:EntryController.create");
  });

  it("同 (worker, work_date) 重复提交 → 200 DUPLICATE_ENTRY 返回既有行；再次申报不同日期正常落库", async () => {
    const ctx = await setup();
    const supplier = await boundSupplierTicket(ctx.tenantId, ctx.supplierId);
    const first = await submit(supplier, entryBody());
    expect(first.status).toBe(200);
    const itemId = String(asRecord(first.json["data"])["itemId"]);

    const dup = await submit(supplier, entryBody());
    expect(dup.status).toBe(200);
    expect(dup.json["ok"]).toBe(false);
    expect(dup.json["code"]).toBe("DUPLICATE_ENTRY");
    expect(asRecord(dup.json["detail"])).toMatchObject({ itemId, duplicate: true, amountCents: 16000 });
    expect((await itemRowsOf(ctx.tenantId)).length).toBe(1);

    const nextDay = await submit(supplier, entryBody({ workDate: "2026-01-06" }));
    expect(nextDay.status).toBe(200);
    expect(nextDay.json["ok"]).toBe(true);
    expect((await itemRowsOf(ctx.tenantId)).length).toBe(2);
  });
});

describe("W5 逐日申报校验与工人匹配（真实 PG）", () => {
  it("非法日历日 422 DATE_INVALID；无身份证未建档 422 WORKER_UNRESOLVED；同名多工人 422 WORKER_AMBIGUOUS", async () => {
    const ctx = await setup();
    const supplier = await boundSupplierTicket(ctx.tenantId, ctx.supplierId);

    const badDate = await submit(supplier, entryBody({ workDate: "2026-02-30" }));
    expect(badDate.status).toBe(422);
    expect(asRecord(badDate.json["detail"])).toMatchObject({ reason: "DATE_INVALID" });

    const unresolved = await submit(supplier, entryBody({ worker: { name: "王五" } }));
    expect(unresolved.status).toBe(422);
    expect(asRecord(unresolved.json["detail"])).toMatchObject({ reason: "WORKER_UNRESOLVED" });

    await tenantTx(ctx.tenantId, async (tx) => {
      await tx.$queryRaw`INSERT INTO worker (id, tenant_id, supplier_id, pii_index, name_masked, id_last4)
        VALUES (gen_random_uuid(), ${ctx.tenantId}::uuid, ${ctx.supplierId}::uuid, 'pii-a', '王*', '1111'),
               (gen_random_uuid(), ${ctx.tenantId}::uuid, ${ctx.supplierId}::uuid, 'pii-b', '王*', '2222')`;
    });
    const ambiguous = await submit(supplier, entryBody({ worker: { name: "王五" } }));
    expect(ambiguous.status).toBe(422);
    expect(asRecord(ambiguous.json["detail"])).toMatchObject({ reason: "WORKER_AMBIGUOUS" });
    expect((await itemRowsOf(ctx.tenantId)).length).toBe(0);
  });

  it("已建档工人（身份证/唯一姓名）匹配不重复建档；金额按 Money 口径", async () => {
    const ctx = await setup();
    const supplier = await boundSupplierTicket(ctx.tenantId, ctx.supplierId);
    const first = await submit(supplier, entryBody());
    const workerId = String(asRecord(first.json["data"])["workerId"]);
    const byIdNo = await submit(supplier, entryBody({ workDate: "2026-01-06" }));
    expect(asRecord(byIdNo.json["data"])["workerId"]).toBe(workerId);
    const byName = await submit(supplier, entryBody({ workDate: "2026-01-07", worker: { name: "张三" } }));
    expect(asRecord(byName.json["data"])["workerId"]).toBe(workerId);
    expect((await workerRowsOf(ctx.tenantId)).length).toBe(1);
    const items = await itemRowsOf(ctx.tenantId);
    expect(items.map((i) => i.amount_cents)).toEqual(["16000", "16000", "16000"]);
  });

  it("请求体含证件原文 → 400 PII_IN_PAYLOAD（L8 硬约束，契约只收 idLast4）", async () => {
    const ctx = await setup();
    const supplier = await boundSupplierTicket(ctx.tenantId, ctx.supplierId);
    const res = await api(base(), "/v1/timesheet/entries", {
      method: "POST", token: supplier,
      body: { workDate: "2026-01-05", worker: { name: "张三", idNo: "110101199001011234" }, hoursHalfStep: 16, rateCents: 2000 },
    });
    expect(res.status).toBe(400);
    expect(res.json["code"]).toBe("PII_IN_PAYLOAD");
    expect((await itemRowsOf(ctx.tenantId)).length).toBe(0);
  });
});

describe("W5 逐日申报会话收紧与 RLS（真实 PG）", () => {
  it("未绑定 supplier 403 SUPPLIER_NOT_BOUND；factory_admin 422 SUPPLIER_REQUIRED（工厂走 W3 导入）；RLS 无租户变量 0 行", async () => {
    const ctx = await setup();
    const unbound = ticketFor(ctx.tenantId, [RoleCode.SUPPLIER]);
    const denied = await submit(unbound, entryBody());
    expect(denied.status).toBe(403);
    expect(asRecord(denied.json["detail"])).toMatchObject({ reason: "SUPPLIER_NOT_BOUND" });

    const factory = await submit(ctx.token, entryBody());
    expect(factory.status).toBe(422);
    expect(asRecord(factory.json["detail"])).toMatchObject({ reason: "SUPPLIER_REQUIRED" });
    expect((await itemRowsOf(ctx.tenantId)).length).toBe(0);

    const raw = await db().$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM timesheet_item`;
    expect(Number(raw[0]?.n)).toBe(0);
  });
});
