// apps/api/test/rls/w4-recon-db.ts —— W4 真实 PG 用例共用夹具：造数、落库查询、响应与审计读取
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { RoleCode } from "@wl/shared";
import { api, db, makeTenant, ticketFor } from "./helpers.js";

export const PERIOD = "2026-03";
export const SUPPLIER_NAME = "比对供应商";

export interface Ctx {
  tenantId: string;
  supplierId: string;
  w1: string;
  w2: string;
  token: string;
}

export interface Reply {
  status: number;
  json: Record<string, unknown>;
}

export interface RunRow {
  id: string;
  status: string;
  diff_count: number;
  timesheet_count: number;
  attendance_count: number;
  declared_total_cents: bigint;
  attendance_base_total_cents: bigint;
  total_delta_cents: bigint;
}

export interface DiffRow {
  rule_code: string;
  work_date: Date;
  amount_delta_cents: bigint;
  item_id: string | null;
  status: string;
}

export interface AuditRow {
  action: string;
  resource_type: string;
  resource_id: string;
  payload_hash: string;
}

export interface TsSeed {
  workerId: string;
  workDate: string;
  hours: number;
  rateCents: number;
  amountCents: number;
  period?: string;
}

export interface AttSeed {
  workerId: string;
  workDate: string;
  hours: number;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? { ...value } : {};
}

export function listOf(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).map((v) => asRecord(v));
}

/** 事务级租户变量（与 PrismaService.withTenant 同口径），供造数与直连校验使用。 */
export async function tenantTx<T>(tenantId: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  });
}

function dateOf(workDate: string): Date {
  return new Date(`${workDate}T00:00:00.000Z`);
}

export async function setupRecon(roles: RoleCode[] = [RoleCode.FACTORY_ADMIN]): Promise<Ctx> {
  const tenantId = await makeTenant("比对工厂");
  const supplierId = randomUUID();
  const w1 = randomUUID();
  const w2 = randomUUID();
  await tenantTx(tenantId, async (tx) => {
    await tx.supplier.create({
      data: { id: supplierId, tenant_id: tenantId, name: SUPPLIER_NAME, credit_code: randomUUID() },
    });
    await tx.worker.createMany({
      data: [
        { id: w1, tenant_id: tenantId, supplier_id: supplierId, pii_index: randomUUID(), name_masked: "张*", id_last4: "1234" },
        { id: w2, tenant_id: tenantId, supplier_id: supplierId, pii_index: randomUUID(), name_masked: "王*", id_last4: "5678" },
      ],
    });
  });
  return { tenantId, supplierId, w1, w2, token: ticketFor(tenantId, roles) };
}

export async function insertTimesheets(ctx: Ctx, rows: readonly TsSeed[]): Promise<void> {
  await tenantTx(ctx.tenantId, async (tx) => {
    await tx.timesheet_item.createMany({
      data: rows.map((r) => ({
        tenant_id: ctx.tenantId,
        worker_id: r.workerId,
        supplier_id: ctx.supplierId,
        period: r.period ?? PERIOD,
        work_date: dateOf(r.workDate),
        hours_half_step: r.hours,
        rate_cents: BigInt(r.rateCents),
        amount_cents: BigInt(r.amountCents),
      })),
    });
  });
}

export async function insertAttendances(ctx: Ctx, rows: readonly AttSeed[]): Promise<void> {
  await tenantTx(ctx.tenantId, async (tx) => {
    await tx.attendance_record.createMany({
      data: rows.map((r) => ({
        tenant_id: ctx.tenantId,
        worker_id: r.workerId,
        work_date: dateOf(r.workDate),
        shift_code: "DAY",
        hours_half_step: r.hours,
      })),
    });
  });
}

/**
 * 基础数据集（period 2026-03）：7 条申报 + 6 条考勤，命中 7 条规则（R-06 未覆盖，由单测覆盖）。
 * 守恒：申报 179,199 − 基准 180,199 = 净额 −1,000（R-01 −1,000 / R-03 +16,000 / R-04 −16,000）。
 */
export async function seedBasic(ctx: Ctx): Promise<void> {
  await insertTimesheets(ctx, [
    { workerId: ctx.w1, workDate: "2026-03-02", hours: 16, rateCents: 2000, amountCents: 16000 },
    { workerId: ctx.w1, workDate: "2026-03-03", hours: 16, rateCents: 2000, amountCents: 16000 },
    { workerId: ctx.w2, workDate: "2026-03-05", hours: 16, rateCents: 2000, amountCents: 16000 },
    { workerId: ctx.w2, workDate: "2026-03-06", hours: 16, rateCents: 2000, amountCents: 99999 },
    { workerId: ctx.w2, workDate: "2026-03-07", hours: 12, rateCents: 2000, amountCents: 12000 },
    { workerId: ctx.w2, workDate: "2026-03-07", hours: 12, rateCents: 2000, amountCents: 12000 },
    { workerId: ctx.w2, workDate: "2026-03-08", hours: 16, rateCents: 900, amountCents: 7200 },
  ]);
  await insertAttendances(ctx, [
    { workerId: ctx.w1, workDate: "2026-03-02", hours: 15 },
    { workerId: ctx.w1, workDate: "2026-03-04", hours: 16 },
    { workerId: ctx.w2, workDate: "2026-03-05", hours: 16 },
    { workerId: ctx.w2, workDate: "2026-03-06", hours: 16 },
    { workerId: ctx.w2, workDate: "2026-03-07", hours: 26 },
    { workerId: ctx.w2, workDate: "2026-03-08", hours: 16 },
  ]);
}

export function postRun(baseUrl: string, ctx: Ctx, supplierId: string = ctx.supplierId, period: string = PERIOD): Promise<Reply> {
  return api(baseUrl, "/v1/recon/runs", { method: "POST", token: ctx.token, body: { supplierId, period } });
}

export async function runsOf(ctx: Ctx): Promise<RunRow[]> {
  return tenantTx(ctx.tenantId, (tx) => tx.$queryRaw<RunRow[]>`
    SELECT id, status::text AS status, diff_count, timesheet_count, attendance_count,
           declared_total_cents, attendance_base_total_cents, total_delta_cents
    FROM recon_run WHERE supplier_id = ${ctx.supplierId}::uuid
    ORDER BY created_at ASC, id ASC`);
}

export async function diffRowsOf(ctx: Ctx, runId: string): Promise<DiffRow[]> {
  return tenantTx(ctx.tenantId, (tx) => tx.$queryRaw<DiffRow[]>`
    SELECT rule_code, work_date, amount_delta_cents, item_id, status::text AS status
    FROM recon_diff WHERE run_id = ${runId}::uuid
    ORDER BY rule_code ASC, work_date ASC, worker_id ASC, id ASC`);
}

/** 独立复算：直接对落库明细求和（不经引擎/汇总代码），校验守恒。 */
export async function sqlSums(ctx: Ctx): Promise<{ declared: bigint; delta: bigint }> {
  return tenantTx(ctx.tenantId, async (tx) => {
    const ts = await tx.$queryRaw<Array<{ s: bigint }>>`
      SELECT COALESCE(sum(amount_cents), 0)::bigint AS s FROM timesheet_item
      WHERE supplier_id = ${ctx.supplierId}::uuid AND period = ${PERIOD}`;
    const df = await tx.$queryRaw<Array<{ s: bigint }>>`
      SELECT COALESCE(sum(amount_delta_cents), 0)::bigint AS s FROM recon_diff
      WHERE supplier_id = ${ctx.supplierId}::uuid AND period = ${PERIOD}`;
    return { declared: ts[0]?.s ?? 0n, delta: df[0]?.s ?? 0n };
  });
}

export async function auditRows(ctx: Ctx): Promise<AuditRow[]> {
  return tenantTx(ctx.tenantId, (tx) => tx.$queryRaw<AuditRow[]>`
    SELECT action, resource_type, resource_id, payload_hash FROM audit_log
    ORDER BY created_at ASC, id ASC`);
}

export async function chainOk(tenantId: string): Promise<boolean> {
  return tenantTx(tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ ok: boolean }>>`SELECT audit_chain_verify(${tenantId}::uuid) AS ok`;
    return rows[0]?.ok === true;
  });
}
