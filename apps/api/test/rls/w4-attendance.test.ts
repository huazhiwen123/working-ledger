// apps/api/test/rls/w4-attendance.test.ts —— W4 D9 考勤导入端到端（真实 PG）：落库 / 共存 / 拒绝 / 幂等 / 跨租户 / RLS / 权限
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RoleCode } from "@wl/shared";
import { buildXlsx } from "../unit/w3-import-fixtures.js";
import { assertRealPostgres, db, makeTenant, startServer, ticketFor, type TestServer } from "./helpers.js";

const PERIOD = "2026-03";
const AT_HEADER = ["姓名", "身份证号", "工作日期", "班次", "工时"];
const AT_ROWS: ReadonlyArray<ReadonlyArray<string | number | null>> = [
  AT_HEADER,
  ["张三", "110101199001011234", "2026-03-05", "白班", 8],
  ["张三", "110101199001011234", "2026-03-06", "夜班", "7.5"],
  ["合计", null, null, null, 15.5],
];
const TS_ROWS: ReadonlyArray<ReadonlyArray<string | number | null>> = [
  ["姓名", "身份证号", "工作日期", "工时", "单价"],
  ["张三", "110101199001011234", "2026-03-05", 8, 20],
];

interface Reply {
  status: number;
  json: Record<string, unknown>;
}
interface Ctx {
  tenantId: string;
  supplierId: string;
  token: string;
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

async function upload(
  path: string,
  token: string,
  name: string,
  buffer: Buffer,
  fields: Record<string, string>,
): Promise<Reply> {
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

async function makeSupplier(tenantId: string): Promise<string> {
  const id = randomUUID();
  await db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    await tx.$queryRaw`INSERT INTO supplier (id, tenant_id, name, credit_code) VALUES (${id}::uuid, ${tenantId}::uuid, '考勤导入供应商', ${randomUUID()})`;
  });
  return id;
}

async function setup(roles: RoleCode[] = [RoleCode.FACTORY_ADMIN]): Promise<Ctx> {
  const tenantId = await makeTenant("考勤导入工厂");
  const supplierId = await makeSupplier(tenantId);
  return { tenantId, supplierId, token: ticketFor(tenantId, roles) };
}

function attSubmit(ctx: Ctx, buffer: Buffer, over: Record<string, string> = {}): Promise<Reply> {
  return upload("/v1/recon/attendance/imports", ctx.token, "att.xlsx", buffer, {
    supplierId: ctx.supplierId,
    period: PERIOD,
    ...over,
  });
}

function attPreview(ctx: Ctx, buffer: Buffer): Promise<Reply> {
  return upload("/v1/recon/attendance/preview", ctx.token, "att.xlsx", buffer, {
    supplierId: ctx.supplierId,
    period: PERIOD,
  });
}

async function tenantRows<T>(tenantId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  });
}

interface AttRow {
  name_masked: string;
  id_last4: string;
  work_date: Date;
  shift_code: string;
  hours_half_step: number;
}

function attendanceRowsOf(tenantId: string, supplierId: string): Promise<AttRow[]> {
  return tenantRows(tenantId, (tx) => tx.$queryRaw<AttRow[]>`
    SELECT w.name_masked, w.id_last4, a.work_date, a.shift_code, a.hours_half_step
    FROM attendance_record a JOIN worker w ON w.id = a.worker_id
    WHERE w.supplier_id = ${supplierId}::uuid
    ORDER BY a.work_date ASC, a.id ASC`);
}

function batchesOf(tenantId: string): Promise<Array<Record<string, unknown>>> {
  return tenantRows(tenantId, (tx) => tx.$queryRaw<Array<Record<string, unknown>>>`
    SELECT kind, status, total_rows, imported_rows, ignored_rows, error_rows
    FROM import_batch ORDER BY created_at ASC, id ASC`);
}

function workerCount(tenantId: string, supplierId: string): Promise<number> {
  return tenantRows(tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM worker WHERE supplier_id = ${supplierId}::uuid`;
    return rows[0]?.n ?? 0;
  });
}

async function attSummary(ctx: Ctx): Promise<Array<[string, string, string, string, number]>> {
  const rows = await attendanceRowsOf(ctx.tenantId, ctx.supplierId);
  return rows.map((r) => [
    r.name_masked,
    r.id_last4,
    r.work_date.toISOString().slice(0, 10),
    r.shift_code,
    r.hours_half_step,
  ]);
}

async function postReconRun(ctx: Ctx): Promise<Reply> {
  const res = await fetch(`${base()}/v1/recon/runs`, {
    method: "POST",
    headers: { authorization: `Bearer ${ctx.token}`, "content-type": "application/json" },
    body: JSON.stringify({ supplierId: ctx.supplierId, period: PERIOD }),
  });
  return { status: res.status, json: asRecord(await res.json()) };
}

describe("W4 考勤导入落库（真实 PG）", () => {
  it("有效行 → IMPORTED：kind=ATTENDANCE、attendance_record 落库、新工人建档", async () => {
    const ctx = await setup();
    const res = await attSubmit(ctx, buildXlsx(AT_ROWS, "考勤导入"));
    expect(res.status).toBe(200);
    expect(res.json["ok"]).toBe(true);
    expect(asRecord(res.json["data"])).toMatchObject({
      status: "IMPORTED",
      importedRows: 2,
      ignoredRows: 1,
      errorRows: 0,
      errors: [],
    });
    expect(await batchesOf(ctx.tenantId)).toEqual([
      { kind: "ATTENDANCE", status: "IMPORTED", total_rows: 3, imported_rows: 2, ignored_rows: 1, error_rows: 0 },
    ]);
    expect(await attSummary(ctx)).toEqual([
      ["张*", "1234", "2026-03-05", "白班", 16],
      ["张*", "1234", "2026-03-06", "夜班", 15],
    ]);
    expect(await workerCount(ctx.tenantId, ctx.supplierId)).toBe(1);
  });

  it("考勤模板下发：200 xlsx（PK 头）", async () => {
    const ctx = await setup();
    const tpl = await fetch(`${base()}/v1/recon/attendance/template`, {
      headers: { authorization: `Bearer ${ctx.token}` },
    });
    expect(tpl.status).toBe(200);
    expect(tpl.headers.get("content-type")).toContain("spreadsheetml");
    expect(Buffer.from(await tpl.arrayBuffer()).subarray(0, 2).toString("latin1")).toBe("PK");
  });
});

describe("W4 考勤与 W3 申报同账期并存（真实 PG）", () => {
  it("同一供应商账期各一批，POST runs 消费考勤基准且守恒", async () => {
    const ctx = await setup();
    expect((await attSubmit(ctx, buildXlsx(AT_ROWS, "考勤导入"))).json["ok"]).toBe(true);
    const ts = await upload("/v1/timesheet/imports", ctx.token, "ts.xlsx", buildXlsx(TS_ROWS), {
      supplierId: ctx.supplierId,
      period: PERIOD,
      rateCents: "2000",
    });
    expect(ts.status).toBe(200);
    expect(ts.json["ok"]).toBe(true);
    expect(await workerCount(ctx.tenantId, ctx.supplierId)).toBe(1);
    expect((await batchesOf(ctx.tenantId)).map((b) => [b["kind"], b["status"]])).toEqual([
      ["ATTENDANCE", "IMPORTED"],
      ["TIMESHEET", "IMPORTED"],
    ]);

    const run = await postReconRun(ctx);
    expect(run.status).toBe(200);
    expect(run.json["ok"]).toBe(true);
    const data = asRecord(run.json["data"]);
    expect(data).toMatchObject({ status: "SUCCEEDED", timesheetCount: 1, attendanceCount: 2 });
    expect(Number(data["diffCount"])).toBeGreaterThan(0);
    expect(Number(data["declaredTotalCents"]) - Number(data["attendanceBaseTotalCents"])).toBe(
      Number(data["deltaNetCents"]),
    );
  });
});

describe("W4 考勤导入拒绝与幂等（真实 PG）", () => {
  it("班次为空 → REJECTED：错误明细落库、0 行 attendance_record、0 工人建档", async () => {
    const ctx = await setup();
    const rows = [AT_HEADER, ["张三", "110101199001011234", "2026-03-05", "", 8]];
    const res = await attSubmit(ctx, buildXlsx(rows));
    expect(res.status).toBe(200);
    expect(res.json["ok"]).toBe(false);
    expect(res.json["code"]).toBe("IMPORT_ROW_INVALID");
    const detail = asRecord(res.json["detail"]);
    expect(detail).toMatchObject({ status: "REJECTED", importedRows: 0, errorRows: 1 });
    const errs = await tenantRows(ctx.tenantId, (tx) =>
      tx.$queryRaw<Array<{ row_no: number; column_letter: string; column_key: string; error_code: string }>>`
        SELECT row_no, column_letter, column_key, error_code FROM import_row_error ORDER BY row_no ASC`);
    expect(errs.map((e) => [e.row_no, e.column_letter, e.column_key, e.error_code])).toEqual([
      [2, "D", "shift", "SHIFT_REQUIRED"],
    ]);
    expect(await attendanceRowsOf(ctx.tenantId, ctx.supplierId)).toEqual([]);
    expect(await workerCount(ctx.tenantId, ctx.supplierId)).toBe(0);
  });

  it("同文件重传 → DUPLICATE_IMPORT 返回原批次，attendance_record 不重复写入", async () => {
    const ctx = await setup();
    const buffer = buildXlsx(AT_ROWS, "考勤导入");
    const first = await attSubmit(ctx, buffer);
    if (first.json["ok"] !== true) throw new Error("expected ok");
    const batchId = String(asRecord(first.json["data"])["batchId"]);
    const again = await attSubmit(ctx, buffer);
    expect(again.json["ok"]).toBe(false);
    expect(again.json["code"]).toBe("DUPLICATE_IMPORT");
    expect(asRecord(again.json["detail"])["batchId"]).toBe(batchId);
    expect(await attendanceRowsOf(ctx.tenantId, ctx.supplierId)).toHaveLength(2);
    expect(await batchesOf(ctx.tenantId)).toHaveLength(1);
  });
});

describe("W4 考勤跨租户与权限（真实 PG）", () => {
  it("跨租户 / RLS / 权限：B 用 A 供应商 404；无租户变量 0 行；individual 403；supplier 仅可读模板", async () => {
    const a = await setup();
    const b = await setup();
    const cross = await attSubmit(b, buildXlsx(AT_ROWS, "考勤导入"), { supplierId: a.supplierId });
    expect(cross.status).toBe(404);
    expect(cross.json["code"]).toBe("RESOURCE_NOT_FOUND");
    expect(await batchesOf(b.tenantId)).toEqual([]);

    expect((await attSubmit(a, buildXlsx(AT_ROWS, "考勤导入"))).json["ok"]).toBe(true);
    const rawAtt = await db().$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM attendance_record`;
    const rawBatch = await db().$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM import_batch`;
    expect(Number(rawAtt[0]?.n)).toBe(0);
    expect(Number(rawBatch[0]?.n)).toBe(0);

    const individual = await setup([RoleCode.INDIVIDUAL]);
    const denied = await attPreview(individual, buildXlsx(AT_ROWS, "考勤导入"));
    expect(denied.status).toBe(403);
    expect(denied.json["code"]).toBe("PERM_DENIED");

    // supplier 只有 recon.read：模板可下，预览 / 导入需 recon.run → 403
    const supplier = await setup([RoleCode.SUPPLIER]);
    const tpl = await fetch(`${base()}/v1/recon/attendance/template`, {
      headers: { authorization: `Bearer ${supplier.token}` },
    });
    expect(tpl.status).toBe(200);
    const supplierPreview = await attPreview(supplier, buildXlsx(AT_ROWS, "考勤导入"));
    expect(supplierPreview.status).toBe(403);
    expect(supplierPreview.json["code"]).toBe("PERM_DENIED");
    const supplierImport = await attSubmit(supplier, buildXlsx(AT_ROWS, "考勤导入"));
    expect(supplierImport.status).toBe(403);
    expect(supplierImport.json["code"]).toBe("PERM_DENIED");
  });
});
