// apps/api/src/modules/recon/recon.repository.ts —— 只本模块 import（R3）
// 一切读写经 PrismaService.withTenant（事务级 app.tenant_id + RLS 第二道兜底）；唯一约束冲突返回 null 由服务层映射。
import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/prisma.service.js";
import type { ReconAttendance, ReconTimesheetItem } from "./recon-types.js";
import type { RuleStatAggregate } from "./recon-summary.js";
import type { StoredRuleRow } from "./rules/rule-registry.js";
import {
  DIFF_INCLUDE,
  DIFF_ORDER_BY,
  isUniqueViolation,
  isoDate,
  monthRange,
  toAttendance,
  toDiffCreate,
  toDiffRecord,
  toRuleStatAggregate,
  toRunRecord,
  toTimesheetItem,
  type CreateRunInput,
  type DiffFilterInput,
  type HistoryResponseRecord,
  type ListDiffsInput,
  type ReconDiffRecord,
  type ReconRunRecord,
  type UpsertRuleInput,
} from "./recon-records.js";

export type {
  CreateRunInput,
  DiffFilterInput,
  ListDiffsInput,
  ReconDiffRecord,
  ReconRunRecord,
  UpsertRuleInput,
} from "./recon-records.js";

@Injectable()
export class ReconRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async supplierExists(supplierId: string, tenantId: string): Promise<boolean> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.supplier.findFirst({ where: { id: supplierId, tenant_id: tenantId }, select: { id: true } });
      return row !== null;
    });
  }

  async supplierName(supplierId: string, tenantId: string): Promise<string | null> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.supplier.findFirst({
        where: { id: supplierId, tenant_id: tenantId },
        select: { name: true },
      });
      return row?.name ?? null;
    });
  }

  async tenantName(tenantId: string): Promise<string | null> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.tenant.findFirst({ where: { id: tenantId }, select: { name: true } });
      return row?.name ?? null;
    });
  }

  async listTimesheetItems(supplierId: string, period: string, tenantId: string): Promise<ReconTimesheetItem[]> {
    return this.prisma.withTenant(async (tx) => {
      const rows = await tx.timesheet_item.findMany({
        where: { tenant_id: tenantId, supplier_id: supplierId, period },
        select: {
          id: true, worker_id: true, period: true, work_date: true,
          hours_half_step: true, rate_cents: true, amount_cents: true, created_at: true,
        },
        orderBy: [{ created_at: "asc" }, { id: "asc" }],
      });
      return rows.map(toTimesheetItem);
    });
  }

  async listAttendances(supplierId: string, period: string, tenantId: string): Promise<ReconAttendance[]> {
    const range = monthRange(period);
    return this.prisma.withTenant(async (tx) => {
      const rows = await tx.attendance_record.findMany({
        where: {
          tenant_id: tenantId,
          worker: { tenant_id: tenantId, supplier_id: supplierId },
          work_date: { gte: range.start, lt: range.end },
        },
        select: { worker_id: true, work_date: true, hours_half_step: true },
        orderBy: [{ worker_id: "asc" }, { work_date: "asc" }],
      });
      return rows.map(toAttendance);
    });
  }

  /** 上一账期每个工人最近一条申报单价（R-08 环比）；按 (work_date, created_at, id) 升序遍历后写覆盖。 */
  async listPreviousRates(supplierId: string, period: string, tenantId: string): Promise<Record<string, number>> {
    return this.prisma.withTenant(async (tx) => {
      const rows = await tx.timesheet_item.findMany({
        where: { tenant_id: tenantId, supplier_id: supplierId, period },
        select: { worker_id: true, rate_cents: true },
        orderBy: [{ worker_id: "asc" }, { work_date: "asc" }, { created_at: "asc" }, { id: "asc" }],
      });
      const rates: Record<string, number> = {};
      for (const row of rows) rates[row.worker_id] = Number(row.rate_cents);
      return rates;
    });
  }

  async listRuleRows(tenantId: string): Promise<StoredRuleRow[]> {
    return this.prisma.withTenant(async (tx) => {
      const rows = await tx.recon_rule.findMany({
        where: { tenant_id: tenantId },
        select: { code: true, enabled: true, config: true },
      });
      return rows.map((r) => ({ code: r.code, enabled: r.enabled, config: r.config }));
    });
  }

  async upsertRule(input: UpsertRuleInput): Promise<void> {
    await this.prisma.withTenant(async (tx) => {
      const config = input.config as Prisma.InputJsonValue;
      await tx.recon_rule.upsert({
        where: { tenant_id_code: { tenant_id: input.tenantId, code: input.code } },
        create: { tenant_id: input.tenantId, code: input.code, enabled: input.enabled, config },
        update: { enabled: input.enabled, config },
      });
    });
  }

  /**
   * 单事务落库（D5）：建 run（RUNNING）→ 批量写 diff → run 置 SUCCEEDED → 旧 SUCCEEDED 置 SUPERSEDED。
   * 同 (tenant, supplier, period) 已有 RUNNING 时部分唯一索引 ux_recon_run_running 触发 P2002 → 返回 null。
   */
  async createRunWithDiffs(input: CreateRunInput): Promise<ReconRunRecord | null> {
    try {
      return await this.prisma.withTenant(async (tx) => {
        const run = await tx.recon_run.create({
          data: {
            tenant_id: input.tenantId,
            supplier_id: input.supplierId,
            period: input.period,
            status: "RUNNING",
            created_by: input.createdBy,
          },
        });
        if (input.diffs.length > 0) {
          await tx.recon_diff.createMany({ data: input.diffs.map((d) => toDiffCreate(d, input, run.id)) });
        }
        const finished = await tx.recon_run.update({
          where: { tenant_id_id: { tenant_id: input.tenantId, id: run.id } },
          data: {
            status: "SUCCEEDED",
            timesheet_count: input.timesheetCount,
            attendance_count: input.attendanceCount,
            diff_count: input.diffs.length,
            declared_total_cents: BigInt(input.declaredTotalCents),
            attendance_base_total_cents: BigInt(input.attendanceBaseTotalCents),
            total_delta_cents: BigInt(input.deltaNetCents),
            finished_at: new Date(),
          },
        });
        await tx.recon_run.updateMany({
          where: {
            tenant_id: input.tenantId,
            supplier_id: input.supplierId,
            period: input.period,
            status: "SUCCEEDED",
            id: { not: run.id },
          },
          data: { status: "SUPERSEDED" },
        });
        return toRunRecord(finished);
      });
    } catch (e) {
      if (isUniqueViolation(e)) return null;
      throw e;
    }
  }

  async findRunById(runId: string, tenantId: string): Promise<ReconRunRecord | null> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.recon_run.findFirst({ where: { id: runId, tenant_id: tenantId } });
      return row === null ? null : toRunRecord(row);
    });
  }

  async findLatestSucceededRun(supplierId: string, period: string, tenantId: string): Promise<ReconRunRecord | null> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.recon_run.findFirst({
        where: { tenant_id: tenantId, supplier_id: supplierId, period, status: "SUCCEEDED" },
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
      });
      return row === null ? null : toRunRecord(row);
    });
  }

  async ruleStatsForRun(runId: string, tenantId: string): Promise<RuleStatAggregate[]> {
    return this.prisma.withTenant(async (tx) => {
      const groups = await tx.recon_diff.groupBy({
        by: ["rule_code"],
        where: { tenant_id: tenantId, run_id: runId },
        _count: { _all: true },
        _sum: { amount_delta_cents: true },
      });
      return groups.map(toRuleStatAggregate);
    });
  }

  async countDiffs(input: DiffFilterInput): Promise<number> {
    return this.prisma.withTenant((tx) => tx.recon_diff.count({ where: this.diffWhere(input) }));
  }

  /** 全量差异（导出用，不分页；上限由服务层按 MAX_EXPORT_ROWS 先 count 拦截）。 */
  async listAllDiffs(input: DiffFilterInput): Promise<ReconDiffRecord[]> {
    return this.prisma.withTenant(async (tx) => {
      const rows = await tx.recon_diff.findMany({
        where: this.diffWhere(input),
        include: DIFF_INCLUDE,
        orderBy: DIFF_ORDER_BY,
      });
      return rows.map(toDiffRecord);
    });
  }

  async listDiffs(input: ListDiffsInput): Promise<{ total: number; items: ReconDiffRecord[] }> {
    const where = this.diffWhere(input);
    return this.prisma.withTenant(async (tx) => {
      const total = await tx.recon_diff.count({ where });
      const rows = await tx.recon_diff.findMany({
        where,
        include: DIFF_INCLUDE,
        orderBy: DIFF_ORDER_BY,
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      });
      return { total, items: rows.map(toDiffRecord) };
    });
  }

  /** D6：同供应商同账期历史 run（非当前 run）已 ACCEPTED/DISPUTED 的差异键，供清单标 historyResponded。 */
  async listHistoryResponses(
    supplierId: string,
    period: string,
    excludeRunId: string,
    tenantId: string,
  ): Promise<HistoryResponseRecord[]> {
    return this.prisma.withTenant(async (tx) => {
      const rows = await tx.recon_diff.findMany({
        where: {
          tenant_id: tenantId,
          supplier_id: supplierId,
          period,
          run_id: { not: excludeRunId },
          status: { in: ["ACCEPTED", "DISPUTED"] },
        },
        select: {
          worker_id: true, work_date: true, rule_code: true,
          status: true, responded_at: true, respond_remark: true,
        },
        orderBy: [{ created_at: "asc" }, { id: "asc" }],
      });
      return rows.map((r) => ({
        workerId: r.worker_id,
        workDate: isoDate(r.work_date),
        ruleCode: r.rule_code,
        status: r.status,
        respondedAt: r.responded_at === null ? null : r.responded_at.toISOString(),
        respondRemark: r.respond_remark,
      }));
    });
  }

  private diffWhere(input: DiffFilterInput): Prisma.recon_diffWhereInput {
    return {
      tenant_id: input.tenantId,
      run_id: input.runId,
      ...(input.status === undefined ? {} : { status: input.status }),
      ...(input.ruleCode === undefined ? {} : { rule_code: input.ruleCode }),
    };
  }
}
