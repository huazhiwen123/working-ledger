// apps/api/src/modules/recon/recon.service.ts —— W4 差异比对编排（唯一业务入口）
// 口径见 docs/W4差异比对设计方案.md §6（接口）、§9（净额守恒）、D2—D5 / D10—D12。
import { Inject, Injectable, Logger } from "@nestjs/common";
import { AppError } from "@wl/shared";
import { SECURITY_ACTIONS, SecurityEventService } from "../../common/security-event.js";
import { currentContext } from "../../common/tenant-context.js";
import { ReconRepository } from "./recon.repository.js";
import type { ReconDiffRecord, ReconRunRecord } from "./recon-records.js";
import { evaluateRecon } from "./recon-engine.js";
import { summarizeRuleStats } from "./recon-summary.js";
import {
  RULE_DEFAULT_CONFIGS,
  RULE_META,
  isRuleCode,
  mergeRuleConfig,
  resolveRuleConfigs,
  ruleMeta,
  type EffectiveRuleSettings,
} from "./rules/rule-registry.js";
import type { RuleCode, RuleType } from "./recon-types.js";
import type {
  ReconDiffList,
  ReconDiffQueryDto,
  ReconDiffRow,
  ReconRuleList,
  ReconRulePatchDto,
  ReconRuleView,
  ReconRunCreateDto,
  ReconRunSummary,
  ReconSummary,
} from "./dto/recon.dto.js";

export const MAX_RECON_ROWS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 上一账期（YYYY-MM）：2026-01 → 2025-12，2026-03 → 2026-02。 */
export function previousPeriod(period: string): string {
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  return month === 1 ? `${String(year - 1)}-12` : `${String(year)}-${String(month - 1).padStart(2, "0")}`;
}

function assertReconSize(timesheetCount: number, attendanceCount: number): void {
  if (timesheetCount > MAX_RECON_ROWS || attendanceCount > MAX_RECON_ROWS) {
    throw new AppError("VALIDATION_FAILED", 422, {
      reason: "RECON_TOO_LARGE",
      message: "单次比对上限 10,000 条申报 + 10,000 条考勤",
    });
  }
}

function toDiffRow(record: ReconDiffRecord): ReconDiffRow {
  const detail = record.detail;
  return {
    diffId: record.id,
    ruleCode: record.ruleCode,
    ruleName: ruleMeta(record.ruleCode).name,
    supplierName: record.supplierName,
    period: record.period,
    workerMasked: record.workerMasked,
    idLast4: record.idLast4,
    workDate: record.workDate,
    declaredHalfSteps: numberOrNull(detail.timesheetHalfSteps),
    attendanceHalfSteps: numberOrNull(detail.attendanceHalfSteps),
    declaredAmountCents: numberOrNull(detail.declaredAmountCents),
    amountDeltaCents: record.amountDeltaCents,
    status: record.status,
    detail,
  };
}

function toRuleView<K extends RuleCode>(
  meta: { code: K; name: string; type: RuleType },
  setting: EffectiveRuleSettings[K],
): ReconRuleView {
  return {
    code: meta.code,
    name: meta.name,
    type: meta.type,
    enabled: setting.enabled,
    config: setting.config,
    defaults: RULE_DEFAULT_CONFIGS[meta.code],
  };
}

@Injectable()
export class ReconService {
  private readonly logger = new Logger(ReconService.name);

  constructor(
    @Inject(ReconRepository) private readonly repo: ReconRepository,
    @Inject(SecurityEventService) private readonly security: SecurityEventService,
  ) {}

  /** 同步比对（D4/D5）：取数 → 引擎 → 单事务落库（旧 SUCCEEDED 置 SUPERSEDED）。 */
  async createRun(dto: ReconRunCreateDto): Promise<ReconRunSummary> {
    const { tenantId, userId } = currentContext();
    if (!(await this.repo.supplierExists(dto.supplierId, tenantId))) {
      await this.recordCrossTenantWrite("supplier", dto.supplierId, { supplierId: dto.supplierId, period: dto.period });
      throw new AppError("RESOURCE_NOT_FOUND", 404);
    }
    const items = await this.repo.listTimesheetItems(dto.supplierId, dto.period, tenantId);
    const attendances = await this.repo.listAttendances(dto.supplierId, dto.period, tenantId);
    assertReconSize(items.length, attendances.length);
    const prevRates = await this.repo.listPreviousRates(dto.supplierId, previousPeriod(dto.period), tenantId);
    const storedRules = await this.repo.listRuleRows(tenantId);
    const evaluation = evaluateRecon({ period: dto.period, items, attendances, prevRates, storedRules });
    const record = await this.repo.createRunWithDiffs({
      tenantId,
      supplierId: dto.supplierId,
      period: dto.period,
      createdBy: userId,
      timesheetCount: items.length,
      attendanceCount: attendances.length,
      declaredTotalCents: evaluation.summary.declaredTotalCents,
      attendanceBaseTotalCents: evaluation.summary.attendanceBaseTotalCents,
      deltaNetCents: evaluation.summary.deltaNetCents,
      diffs: evaluation.diffs,
    });
    if (record === null) {
      throw new AppError("VALIDATION_FAILED", 422, {
        reason: "RECON_RUN_IN_PROGRESS",
        message: "同供应商同账期已有比对任务在执行",
      });
    }
    return this.buildRunSummary(record, tenantId);
  }

  async getRun(runId: string): Promise<ReconRunSummary> {
    const { tenantId } = currentContext();
    const record = await this.repo.findRunById(runId, tenantId);
    if (record === null) throw new AppError("RESOURCE_NOT_FOUND", 404);
    return this.buildRunSummary(record, tenantId);
  }

  /** 差异清单：runId 缺省取该 (supplier, period) 最新 SUCCEEDED run；runId 与 supplier/period 不一致按 404。 */
  async listDiffs(query: ReconDiffQueryDto): Promise<ReconDiffList> {
    const { tenantId } = currentContext();
    const run = await this.resolveRun(query, tenantId);
    const { total, items } = await this.repo.listDiffs({
      tenantId,
      runId: run.id,
      status: query.status,
      ruleCode: query.ruleCode,
      page: query.page,
      pageSize: query.pageSize,
    });
    return {
      runId: run.id,
      total,
      page: query.page,
      pageSize: query.pageSize,
      items: items.map(toDiffRow),
    };
  }

  async getSummary(supplierId: string, period: string): Promise<ReconSummary> {
    const { tenantId } = currentContext();
    const run = await this.repo.findLatestSucceededRun(supplierId, period, tenantId);
    if (run === null) throw new AppError("RESOURCE_NOT_FOUND", 404);
    const totals = summarizeRuleStats({
      declaredTotalCents: run.declaredTotalCents,
      attendanceBaseTotalCents: run.attendanceBaseTotalCents,
      ruleStats: await this.repo.ruleStatsForRun(run.id, tenantId),
    });
    return {
      runId: run.id,
      supplierId: run.supplierId,
      period: run.period,
      declaredTotalCents: totals.declaredTotalCents,
      attendanceBaseTotalCents: totals.attendanceBaseTotalCents,
      deltaNetCents: totals.deltaNetCents,
      diffCount: totals.diffCount,
      byRule: totals.byRule,
      balanced: totals.balanced,
    };
  }

  async getRules(): Promise<ReconRuleList> {
    const { tenantId } = currentContext();
    const settings = resolveRuleConfigs(await this.repo.listRuleRows(tenantId));
    return { rules: RULE_META.map((meta) => toRuleView(meta, settings[meta.code])) };
  }

  /** 规则配置：enabled / config 覆盖片段按规则 schema 与默认值合并后 upsert；返回生效值。 */
  async patchRule(code: string, dto: ReconRulePatchDto): Promise<ReconRuleView> {
    const { tenantId } = currentContext();
    if (!isRuleCode(code)) {
      throw new AppError("VALIDATION_FAILED", 422, { reason: "RULE_CODE_INVALID", message: "未知规则代码" });
    }
    const stored = await this.repo.listRuleRows(tenantId);
    const existing = stored.find((row) => row.code === code);
    const existingConfig = isRecord(existing?.config) ? existing.config : {};
    const merged = this.mergeConfigOrThrow(code, { ...existingConfig, ...(dto.config ?? {}) });
    const enabled = dto.enabled ?? existing?.enabled ?? true;
    await this.repo.upsertRule({ tenantId, code, enabled, config: merged });
    return toRuleView(ruleMeta(code), resolveRuleConfigs([{ code, enabled, config: merged }])[code]);
  }

  private mergeConfigOrThrow(code: RuleCode, raw: unknown): unknown {
    try {
      return mergeRuleConfig(code, raw);
    } catch (e) {
      throw new AppError("VALIDATION_FAILED", 422, {
        reason: "RULE_CONFIG_INVALID",
        message: e instanceof Error ? e.message : "规则配置不合法",
      });
    }
  }

  private async resolveRun(query: ReconDiffQueryDto, tenantId: string): Promise<ReconRunRecord> {
    if (query.runId !== undefined) {
      const run = await this.repo.findRunById(query.runId, tenantId);
      if (run === null || run.supplierId !== query.supplierId || run.period !== query.period) {
        throw new AppError("RESOURCE_NOT_FOUND", 404);
      }
      return run;
    }
    const latest = await this.repo.findLatestSucceededRun(query.supplierId, query.period, tenantId);
    if (latest === null) throw new AppError("RESOURCE_NOT_FOUND", 404);
    return latest;
  }

  private async buildRunSummary(record: ReconRunRecord, tenantId: string): Promise<ReconRunSummary> {
    const totals = summarizeRuleStats({
      declaredTotalCents: record.declaredTotalCents,
      attendanceBaseTotalCents: record.attendanceBaseTotalCents,
      ruleStats: await this.repo.ruleStatsForRun(record.id, tenantId),
    });
    return {
      runId: record.id,
      supplierId: record.supplierId,
      period: record.period,
      status: record.status,
      timesheetCount: record.timesheetCount,
      attendanceCount: record.attendanceCount,
      diffCount: record.diffCount,
      declaredTotalCents: record.declaredTotalCents,
      attendanceBaseTotalCents: record.attendanceBaseTotalCents,
      deltaNetCents: record.deltaNetCents,
      byRule: totals.byRule,
      createdBy: record.createdBy,
      createdAt: record.createdAt,
      finishedAt: record.finishedAt,
    };
  }

  private async recordCrossTenantWrite(
    resourceType: string,
    resourceId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.security.record({
        action: SECURITY_ACTIONS.CROSS_TENANT_WRITE,
        resourceType,
        resourceId,
        payload,
      });
    } catch (e) {
      this.logger.error(`SECURITY_EVENT_WRITE_FAILED action=CROSS_TENANT_WRITE resource=${resourceId}`, e as Error);
    }
  }
}
