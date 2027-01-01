// apps/api/test/rls/w3-import.test.ts —— W3 工时导入端到端（真实 PG）：落库 / 整批原子 / 幂等 / 并发 / 跨租户 / RLS / 权限
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RoleCode } from "@wl/shared";
import { buildXlsx, CLEAN_ROWS } from "../unit/w3-import-fixtures.js";
import { assertRealPostgres, boundSupplierTicket, db, makeTenant, startServer, ticketFor, type TestServer } from "./helpers.js";

const PERIOD = "2026-01";
const ALT_ROWS: ReadonlyArray<ReadonlyArray<string | number | null>> = [
  ["姓名", "身份证号", "工作日期", "工时", "单价", "备注"],
  ["李四", "110101199001019876", "2026-01-08", 8, 22, null],
];

interface Reply { status: number; json: Record<string, unknown>; }
interface Ctx { tenantId: string; supplierId: string; token: string; }
interface ItemRow {
  period: string; work_date: Date; hours_half_step: number;
  rate_cents: bigint; amount_cents: bigint; source_import_id: string | null;
}
interface WorkerRow { pii_index: string; name_masked: string; id_last4: string; }
interface ErrRow {
  row_no: number; column_letter: string | null; column_key: string | null;
  error_code: string; raw_value: string | null;
}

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

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? { ...value } : {};
}

function listOf(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).map((v) => asRecord(v));
}

function fixture(name: string): Buffer {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)));
}

async function upload(path: string, token: string, name: string, buffer: Buffer, fields: Record<string, string>): Promise<Reply> {
  const form = new FormData();
  form.append("file", new Blob([buffer]), name);
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  const res = await fetch(`${base()}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  const parsed: unknown = await res.json();
  return { status: res.status, json: asRecord(parsed) };
}

async function getJson(path: string, token: string): Promise<Reply> {
  const res = await fetch(`${base()}${path}`, { headers: { authorization: `Bearer ${token}` } });
  const parsed: unknown = await res.json();
  return { status: res.status, json: asRecord(parsed) };
}

async function makeSupplier(tenantId: string): Promise<string> {
  const id = randomUUID();
  await db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    await tx.$queryRaw`INSERT INTO supplier (id, tenant_id, name, credit_code) VALUES (${id}::uuid, ${tenantId}::uuid, '导入测试供应商', ${randomUUID()})`;
  });
  return id;
}

async function setup(roles: RoleCode[] = [RoleCode.FACTORY_ADMIN]): Promise<Ctx> {
  const tenantId = await makeTenant("导入工厂");
  const supplierId = await makeSupplier(tenantId);
  // W5 §4.1：supplier 会话走绑定 member（自助接口取绑定值），工厂票据仍直发
  const token = roles.includes(RoleCode.SUPPLIER)
    ? await boundSupplierTicket(tenantId, supplierId)
    : ticketFor(tenantId, roles);
  return { tenantId, supplierId, token };
}

function submit(ctx: Ctx, buffer: Buffer, name = "clean.xlsx", over: Record<string, string> = {}): Promise<Reply> {
  return upload("/v1/timesheet/imports", ctx.token, name, buffer, {
    supplierId: ctx.supplierId, period: PERIOD, rateCents: "2200", ...over,
  });
}

function preview(ctx: Ctx, buffer: Buffer, name = "clean.xlsx", over: Record<string, string> = {}): Promise<Reply> {
  return upload("/v1/timesheet/imports/preview", ctx.token, name, buffer, {
    supplierId: ctx.supplierId, period: PERIOD, ...over,
  });
}

async function batchRow(tenantId: string, batchId: string): Promise<Record<string, unknown> | undefined> {
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    const rows = await tx.$queryRaw<Array<Record<string, unknown>>>`
      SELECT status, total_rows, imported_rows, ignored_rows, error_rows, file_sha256, template_version, created_by
      FROM import_batch WHERE id = ${batchId}::uuid`;
    return rows[0];
  });
}

async function batchCount(tenantId: string): Promise<number> {
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    const rows = await tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM import_batch`;
    return rows[0]?.n ?? 0;
  });
}

async function errorRowsOf(tenantId: string, batchId: string): Promise<ErrRow[]> {
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return tx.$queryRaw<ErrRow[]>`
      SELECT row_no, column_letter, column_key, error_code, raw_value
      FROM import_row_error WHERE batch_id = ${batchId}::uuid ORDER BY row_no ASC, column_key ASC`;
  });
}

async function itemsOfBatch(tenantId: string, batchId: string): Promise<ItemRow[]> {
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return tx.$queryRaw<ItemRow[]>`
      SELECT period, work_date, hours_half_step, rate_cents, amount_cents, source_import_id
      FROM timesheet_item WHERE source_import_id = ${batchId}::uuid ORDER BY work_date ASC`;
  });
}

async function itemsOfSupplier(tenantId: string, supplierId: string): Promise<number> {
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    const rows = await tx.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM timesheet_item WHERE supplier_id = ${supplierId}::uuid`;
    return rows[0]?.n ?? 0;
  });
}

async function workersOf(tenantId: string, supplierId: string): Promise<WorkerRow[]> {
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return tx.$queryRaw<WorkerRow[]>`
      SELECT pii_index, name_masked, id_last4 FROM worker
      WHERE supplier_id = ${supplierId}::uuid ORDER BY id_last4 ASC`;
  });
}

describe("W3 成功导入落库（真实 PG）", () => {
  it("干净文件 → IMPORTED：批次、明细金额/账期/来源、工人按盲索引建档、GET 回读一致", async () => {
    const ctx = await setup();
    const res = await submit(ctx, buildXlsx(CLEAN_ROWS));
    expect(res.status).toBe(200);
    expect(res.json["ok"]).toBe(true);
    const data = asRecord(res.json["data"]);
    expect(data["status"]).toBe("IMPORTED");
    expect([data["importedRows"], data["ignoredRows"], data["errorRows"]]).toEqual([2, 0, 0]);
    const batchId = String(data["batchId"]);

    const batch = await batchRow(ctx.tenantId, batchId);
    expect(batch).toMatchObject({
      status: "IMPORTED", total_rows: 2, imported_rows: 2, ignored_rows: 0, error_rows: 0, template_version: "v1",
    });
    expect(String(batch?.["file_sha256"])).toMatch(/^[0-9a-f]{64}$/);
    expect(String(batch?.["created_by"])).toMatch(/^[0-9a-f-]{36}$/);

    const items = await itemsOfBatch(ctx.tenantId, batchId);
    expect(items.map((i) => [
      i.period, i.work_date.toISOString().slice(0, 10), i.hours_half_step,
      Number(i.rate_cents), Number(i.amount_cents), i.source_import_id,
    ])).toEqual([
      [PERIOD, "2026-01-05", 16, 2200, 17600, batchId],
      [PERIOD, "2026-01-06", 15, 2200, 16500, batchId],
    ]);

    const workers = await workersOf(ctx.tenantId, ctx.supplierId);
    expect(workers.map((w) => [w.name_masked, w.id_last4])).toEqual([["张*", "1234"], ["王*", "5678"]]);
    for (const w of workers) expect(w.pii_index).toMatch(/^[0-9a-f]{64}$/);
    expect(workers.map((w) => w.pii_index)).not.toContain("110101199001011234");

    const got = await getJson(`/v1/timesheet/imports/${batchId}`, ctx.token);
    expect(got.status).toBe(200);
    expect(asRecord(got.json["data"])).toMatchObject({ batchId, status: "IMPORTED", importedRows: 2, errors: [] });
  });

  it("模板下发：200 xlsx（PK 头）", async () => {
    const ctx = await setup();
    const res = await fetch(`${base()}/v1/timesheet/imports/template`, {
      headers: { authorization: `Bearer ${ctx.token}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("spreadsheetml");
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.subarray(0, 2).toString("latin1")).toBe("PK");
  });
});

describe("W3 整批原子：错误批次 REJECTED（真实 PG）", () => {
  it("行级错误 → REJECTED 批次与错误明细落库、timesheet_item 0 行、无工人建档、GET 回读", async () => {
    const ctx = await setup();
    const res = await submit(ctx, fixture("synthetic-factory-a.xlsx"), "synthetic-factory-a.xlsx");
    expect(res.status).toBe(200);
    expect(res.json["ok"]).toBe(false);
    expect(res.json["code"]).toBe("IMPORT_ROW_INVALID");
    const detail = asRecord(res.json["detail"]);
    expect(detail["status"]).toBe("REJECTED");
    expect([detail["totalRows"], detail["importedRows"], detail["ignoredRows"], detail["errorRows"]]).toEqual([11, 0, 3, 3]);
    const batchId = String(detail["batchId"]);

    const batch = await batchRow(ctx.tenantId, batchId);
    expect(batch).toMatchObject({ status: "REJECTED", imported_rows: 0, error_rows: 3 });
    const errs = await errorRowsOf(ctx.tenantId, batchId);
    expect(errs.map((e) => [e.row_no, e.column_letter, e.column_key, e.error_code])).toEqual([
      [7, "C", "workDate", "DUPLICATE_ROW"],
      [8, "D", "hours", "HOURS_REQUIRED"],
      [9, "D", "hours", "HOURS_RANGE"],
    ]);
    expect(errs[2]?.raw_value).toBe("-2");
    expect(await itemsOfBatch(ctx.tenantId, batchId)).toEqual([]);
    expect(await itemsOfSupplier(ctx.tenantId, ctx.supplierId)).toBe(0);
    expect(await workersOf(ctx.tenantId, ctx.supplierId)).toEqual([]);

    const got = await getJson(`/v1/timesheet/imports/${batchId}`, ctx.token);
    expect(got.status).toBe(200);
    const gotData = asRecord(got.json["data"]);
    expect(gotData["status"]).toBe("REJECTED");
    expect(listOf(gotData["errors"]).map((e) => [e["row"], e["code"]])).toEqual([
      [7, "DUPLICATE_ROW"], [8, "HOURS_REQUIRED"], [9, "HOURS_RANGE"],
    ]);
  });
});

describe("W3 幂等与并发（真实 PG）", () => {
  it("同文件重传 / 同账期不同文件 / 同文件换账期 → DUPLICATE_IMPORT 原批次，不重复落库", async () => {
    const ctx = await setup();
    const buffer = buildXlsx(CLEAN_ROWS);
    const first = await submit(ctx, buffer);
    expect(first.json["ok"]).toBe(true);
    const batchId = String(asRecord(first.json["data"])["batchId"]);

    const again = await submit(ctx, buffer);
    expect(again.status).toBe(200);
    expect(again.json["ok"]).toBe(false);
    expect(again.json["code"]).toBe("DUPLICATE_IMPORT");
    expect(asRecord(again.json["detail"])["batchId"]).toBe(batchId);

    const otherFile = await submit(ctx, buildXlsx(ALT_ROWS), "alt.xlsx");
    expect(otherFile.json["code"]).toBe("DUPLICATE_IMPORT");
    expect(asRecord(otherFile.json["detail"])["batchId"]).toBe(batchId);

    const otherPeriod = await submit(ctx, buffer, "clean.xlsx", { period: "2026-02" });
    expect(otherPeriod.json["code"]).toBe("DUPLICATE_IMPORT");
    expect(await batchCount(ctx.tenantId)).toBe(1);
    expect((await itemsOfBatch(ctx.tenantId, batchId)).length).toBe(2);
  });

  it("并发同文件：唯一约束兜底 → 一个 IMPORTED、一个 DUPLICATE_IMPORT，落库仅一次", async () => {
    const ctx = await setup();
    const buffer = buildXlsx(CLEAN_ROWS);
    const [r1, r2] = await Promise.all([submit(ctx, buffer), submit(ctx, buffer)]);
    const replies = [r1, r2];
    expect(replies.map((r) => r.status)).toEqual([200, 200]);
    const winners = replies.filter((r) => r.json["ok"] === true);
    const losers = replies.filter((r) => r.json["ok"] === false);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]?.json["code"]).toBe("DUPLICATE_IMPORT");
    const batchId = String(asRecord(winners[0]?.json["data"])["batchId"]);
    expect(asRecord(losers[0]?.json["detail"])["batchId"]).toBe(batchId);
    expect(await batchCount(ctx.tenantId)).toBe(1);
    expect((await itemsOfBatch(ctx.tenantId, batchId)).length).toBe(2);
    expect((await workersOf(ctx.tenantId, ctx.supplierId)).length).toBe(2);
  });
});

describe("W3 跨租户、RLS 与权限（真实 PG）", () => {
  it("跨租户：B 用 A 的 supplierId 预览/导入 404；B 查 A 批次 404；B 上下文直连读不到 A 数据", async () => {
    const a = await setup();
    const b = await setup();
    const crossPreview = await preview(b, buildXlsx(CLEAN_ROWS), "clean.xlsx", { supplierId: a.supplierId });
    expect(crossPreview.status).toBe(404);
    expect(crossPreview.json["code"]).toBe("RESOURCE_NOT_FOUND");
    const crossImport = await submit(b, buildXlsx(CLEAN_ROWS), "clean.xlsx", { supplierId: a.supplierId });
    expect(crossImport.status).toBe(404);
    expect(await batchCount(b.tenantId)).toBe(0);

    const okRes = await submit(a, buildXlsx(CLEAN_ROWS));
    const batchId = String(asRecord(okRes.json["data"])["batchId"]);
    const crossGet = await getJson(`/v1/timesheet/imports/${batchId}`, b.token);
    expect(crossGet.status).toBe(404);
    expect(crossGet.json["code"]).toBe("RESOURCE_NOT_FOUND");
    expect(await batchRow(b.tenantId, batchId)).toBeUndefined();
    expect(await itemsOfBatch(b.tenantId, batchId)).toEqual([]);
  });

  it("无租户变量直连新表 0 行；individual 无 timesheet.import → 403；supplier 角色可预览且身份证掩码", async () => {
    const a = await setup();
    expect((await submit(a, buildXlsx(CLEAN_ROWS))).json["ok"]).toBe(true);
    expect((await submit(a, fixture("synthetic-factory-a.xlsx"), "a.xlsx")).json["ok"]).toBe(false);
    const rawBatches = await db().$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM import_batch`;
    expect(Number(rawBatches[0]?.n)).toBe(0);
    const rawErrors = await db().$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM import_row_error`;
    expect(Number(rawErrors[0]?.n)).toBe(0);

    const noPerm = await setup([RoleCode.INDIVIDUAL]);
    const denied = await preview(noPerm, buildXlsx(CLEAN_ROWS));
    expect(denied.status).toBe(403);
    expect(denied.json["code"]).toBe("PERM_DENIED");
    const deniedImport = await submit(noPerm, buildXlsx(CLEAN_ROWS));
    expect(deniedImport.status).toBe(403);
    expect(await batchCount(noPerm.tenantId)).toBe(0);

    const supplier = await setup([RoleCode.SUPPLIER]);
    const ok = await preview(supplier, buildXlsx(CLEAN_ROWS));
    expect(ok.status).toBe(200);
    const samples = listOf(asRecord(ok.json["data"])["sampleRows"]);
    expect(samples).toHaveLength(2);
    expect(asRecord(samples[0]?.["values"])["idNo"]).toBe("********1234");
    expect(JSON.stringify(ok.json)).not.toContain("110101199001011234");
  });
});
