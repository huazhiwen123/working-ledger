// apps/api/src/modules/recon/recon-records.ts —— 仓储行记录类型与纯映射（Prisma 行 → 领域记录 / 写入行）
// 从 recon.repository.ts 拆出，避免单文件超 300 行；不含任何 DB 访问。
import { Prisma, type ReconRunStatus } from "@prisma/client";
import type { DiffStatus } from "@wl/shared";
import type { ReconAttendance, ReconDiffDraft, ReconTimesheetItem } from "./recon-types.js";
import type { RuleCode } from "./recon-types.js";
import type { RuleStatAggregate } from "./recon-summary.js";
import type { StoredRuleRow } from "./rules/rule-registry.js";
import { isRuleCode } from "./rules/rule-registry.js";

export interface ReconRunRecord {
  id: string;
  supplierId: string;
  period: string;
  status: ReconRunStatus;
  timesheetCount: number;
  attendanceCount: number;
  diffCount: number;
  declaredTotalCents: number;
  attendanceBaseTotalCents: number;
  deltaNetCents: number;
  createdBy: string;
  createdAt: string;
  finishedAt: string | null;
}

export interface ReconDiffRecord {
  id: string;
  runId: string;
  ruleCode: RuleCode;
  supplierName: string;
  period: string;
  workerId: string;
  workerMasked: string;
  idLast4: string;
  workDate: string;
  amountDeltaCents: number;
  status: DiffStatus;
  respondedAt: string | null;
  respondRemark: string | null;
  detail: Record<string, unknown>;
}

export interface HistoryResponseRecord {
  workerId: string;
  workDate: string;
  ruleCode: string;
  status: DiffStatus;
  respondedAt: string | null;
  respondRemark: string | null;
}

export interface RespondDiffTarget {
  id: string;
  supplierId: string;
  runId: string;
  period: string;
  workerId: string;
  workDate: string;
  ruleCode: RuleCode;
  status: DiffStatus;
  runStatus: ReconRunStatus;
}

export interface RespondDiffUpdate {
  diffId: string;
  tenantId: string;
  supplierId: string;
  userId: string;
  status: "ACCEPTED" | "DISPUTED";
  remark: string | null;
}

export interface RespondBatchUpdate {
  diffIds: readonly string[];
  tenantId: string;
  supplierId: string;
  userId: string;
  remark: string | null;
}

export interface RespondUpdated {
  status: DiffStatus;
  respondedAt: string;
  respondRemark: string | null;
}

export interface RespondTargetRow {
  id: string;
  supplier_id: string;
  run_id: string;
  period: string;
  worker_id: string;
  work_date: Date;
  rule_code: string;
  status: DiffStatus;
  run: { status: ReconRunStatus };
}

export interface CreateRunInput {
  tenantId: string;
  supplierId: string;
  period: string;
  createdBy: string;
  timesheetCount: number;
  attendanceCount: number;
  declaredTotalCents: number;
  attendanceBaseTotalCents: number;
  deltaNetCents: number;
  diffs: readonly ReconDiffDraft[];
}

export interface DiffFilterInput {
  tenantId: string;
  runId: string;
  status?: DiffStatus | undefined;
  ruleCode?: RuleCode | undefined;
}

export interface ListDiffsInput extends DiffFilterInput {
  page: number;
  pageSize: number;
}

/** 差异稳定排序：rule_code, work_date, worker_id, id（分页查询与全量导出共用）。 */
export const DIFF_ORDER_BY: Prisma.recon_diffOrderByWithRelationInput[] = [
  { rule_code: "asc" },
  { work_date: "asc" },
  { worker_id: "asc" },
  { id: "asc" },
];

export interface UpsertRuleInput {
  tenantId: string;
  code: RuleCode;
  enabled: boolean;
  config: unknown;
}

export type DiffWithNames = Prisma.recon_diffGetPayload<{
  include: {
    worker: { select: { name_masked: true; id_last4: true } };
    supplier: { select: { name: true } };
  };
}>;

export const DIFF_INCLUDE = {
  worker: { select: { name_masked: true, id_last4: true } },
  supplier: { select: { name: true } },
} as const;

export function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

export function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** YYYY-MM → [当月 1 日, 次月 1 日)（UTC 日期列）。 */
export function monthRange(period: string): { start: Date; end: Date } {
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  return { start: new Date(Date.UTC(year, month - 1, 1)), end: new Date(Date.UTC(year, month, 1)) };
}

function asRecord(value: Prisma.JsonValue): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) out[key] = v;
  return out;
}

export function toRunRecord(row: {
  id: string;
  supplier_id: string;
  period: string;
  status: ReconRunStatus;
  timesheet_count: number;
  attendance_count: number;
  diff_count: number;
  declared_total_cents: bigint;
  attendance_base_total_cents: bigint;
  total_delta_cents: bigint;
  created_by: string;
  created_at: Date;
  finished_at: Date | null;
}): ReconRunRecord {
  return {
    id: row.id,
    supplierId: row.supplier_id,
    period: row.period,
    status: row.status,
    timesheetCount: row.timesheet_count,
    attendanceCount: row.attendance_count,
    diffCount: row.diff_count,
    declaredTotalCents: Number(row.declared_total_cents),
    attendanceBaseTotalCents: Number(row.attendance_base_total_cents),
    deltaNetCents: Number(row.total_delta_cents),
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
    finishedAt: row.finished_at === null ? null : row.finished_at.toISOString(),
  };
}

export function toDiffRecord(row: DiffWithNames): ReconDiffRecord {
  if (!isRuleCode(row.rule_code)) throw new Error(`RECON_DIFF_RULE_CODE_UNKNOWN: ${row.rule_code}`);
  return {
    id: row.id,
    runId: row.run_id,
    ruleCode: row.rule_code,
    supplierName: row.supplier.name,
    period: row.period,
    workerId: row.worker_id,
    workerMasked: row.worker.name_masked,
    idLast4: row.worker.id_last4,
    workDate: isoDate(row.work_date),
    amountDeltaCents: Number(row.amount_delta_cents),
    status: row.status,
    respondedAt: row.responded_at === null ? null : row.responded_at.toISOString(),
    respondRemark: row.respond_remark,
    detail: asRecord(row.detail),
  };
}

export function toRespondTarget(row: RespondTargetRow): RespondDiffTarget {
  if (!isRuleCode(row.rule_code)) throw new Error(`RECON_DIFF_RULE_CODE_UNKNOWN: ${row.rule_code}`);
  return {
    id: row.id,
    supplierId: row.supplier_id,
    runId: row.run_id,
    period: row.period,
    workerId: row.worker_id,
    workDate: isoDate(row.work_date),
    ruleCode: row.rule_code,
    status: row.status,
    runStatus: row.run.status,
  };
}

export function toDiffCreate(diff: ReconDiffDraft, input: CreateRunInput, runId: string): Prisma.recon_diffCreateManyInput {
  return {
    tenant_id: input.tenantId,
    run_id: runId,
    supplier_id: input.supplierId,
    period: input.period,
    worker_id: diff.workerId,
    work_date: new Date(`${diff.workDate}T00:00:00.000Z`),
    item_id: diff.itemId,
    rule_code: diff.ruleCode,
    amount_delta_cents: BigInt(diff.amountDeltaCents),
    detail: diff.detail as Prisma.InputJsonValue,
  };
}

export function toTimesheetItem(row: {
  id: string;
  worker_id: string;
  period: string;
  work_date: Date;
  hours_half_step: number;
  rate_cents: bigint;
  amount_cents: bigint;
  created_at: Date;
}): ReconTimesheetItem {
  return {
    id: row.id,
    workerId: row.worker_id,
    period: row.period,
    workDate: isoDate(row.work_date),
    hoursHalfStep: row.hours_half_step,
    rateCents: Number(row.rate_cents),
    amountCents: Number(row.amount_cents),
    createdAt: row.created_at.toISOString(),
  };
}

export function toAttendance(row: {
  worker_id: string;
  work_date: Date;
  hours_half_step: number;
}): ReconAttendance {
  return {
    workerId: row.worker_id,
    workDate: isoDate(row.work_date),
    hoursHalfStep: row.hours_half_step,
  };
}

export function toRuleStatAggregate(g: {
  rule_code: string;
  _count: { _all: number };
  _sum: { amount_delta_cents: bigint | null };
}): RuleStatAggregate {
  return {
    ruleCode: g.rule_code,
    count: g._count._all,
    deltaCents: Number(g._sum.amount_delta_cents ?? 0n),
  };
}

export type { StoredRuleRow };
