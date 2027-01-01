// apps/api/src/modules/recon/recon.service.ts —— W4 差异比对编排（唯一业务入口）
// 口径见 docs/W4差异比对设计方案.md §6（接口）、§9（净额守恒）、D2—D5 / D10—D12。
import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { AppError } from "@wl/shared";
import { EXPORT_ACTIONS, SECURITY_ACTIONS, SecurityEventService, type AuditAction } from "../../common/security-event.js";
import { currentContext } from "../../common/tenant-context.js";
import { ReconRepository } from "./recon.repository.js";
import type { ReconRunRecord } from "./recon-records.js";
import { evaluateRecon } from "./recon-engine.js";
import { buildReconCsv, MAX_EXPORT_ROWS } from "./recon-export.js";
import { PDF_DETAIL_LIMIT, renderReconReportPdf } from "./recon-report-pdf.js";
import { summarizeRuleStats } from "./recon-summary.js";
import { RULE_META, isRuleCode, mergeRuleConfig, resolveRuleConfigs, ruleMeta } from "./rules/rule-registry.js";
import { assertReconSize, attachHistory, isRecord, toDiffRow, toRuleView } from "./recon-mappers.js";
import type { RuleCode } from "./recon-types.js";
import type {
  ReconDiffList,
  ReconRuleList,
  ReconRulePatchDto,
  ReconRuleView,
  ReconRunCreateDto,
  ReconRunSummary,
  ReconSummary,
  ResolvedReconDiffExportQuery,
  ResolvedReconDiffQuery,
} from "./dto/recon.dto.js";

export { MAX_RECON_ROWS } from "./recon-mappers.js";

export interface ReconCsvExport {
  body: Buffer;
  filename: string;
  exportId: string;
  rowCount: number;
}

export interface ReconPdfExport {
  body: Buffer;
  filename: string;
  exportId: string;
}

/** 上一账期（YYYY-MM）：2026-01 → 2025-12，2026-03 → 2026-02。 */
export function previousPeriod(period: string): string {
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  return month === 1 ? `${String(year - 1)}-12` : `${String(year)}-${String(month - 1).padStart(2, "0")}`;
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
  async listDiffs(query: ResolvedReconDiffQuery): Promise<ReconDiffList> {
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
    const history = await this.repo.listHistoryResponses(query.supplierId, run.period, run.id, tenantId);
    return {
      runId: run.id,
      total,
      page: query.page,
      pageSize: query.pageSize,
      items: attachHistory(items, history),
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

  /** CSV 导出（D7/D10）：过滤同 diffs，忽略分页；>5,000 行 422 EXPORT_TOO_LARGE；写 EXPORT:* 审计（失败即导出失败）。 */
  async exportCsv(query: ResolvedReconDiffExportQuery): Promise<ReconCsvExport> {
    const { tenantId } = currentContext();
    const run = await this.resolveRun(query, tenantId);
    const filter = { tenantId, runId: run.id, status: query.status, ruleCode: query.ruleCode };
    const total = await this.repo.countDiffs(filter);
    if (total > MAX_EXPORT_ROWS) {
      throw new AppError("VALIDATION_FAILED", 422, {
        reason: "EXPORT_TOO_LARGE",
        message: `单次导出上限 ${String(MAX_EXPORT_ROWS)} 行`,
      });
    }
    const items = await this.repo.listAllDiffs(filter);
    const csv = buildReconCsv(items.map((r) => toDiffRow(r)));
    const exportId = randomUUID();
    await this.recordExport(EXPORT_ACTIONS.RECON_DIFFS_CSV, exportId, {
      supplierId: query.supplierId,
      period: query.period,
      runId: run.id,
      status: query.status ?? null,
      ruleCode: query.ruleCode ?? null,
    });
    return {
      body: Buffer.from(csv, "utf8"),
      filename: `recon-diffs-${run.period}-${run.id.slice(0, 8)}.csv`,
      exportId,
      rowCount: items.length,
    };
  }

  /** PDF 报告（§8.2/D10）：同源汇总 + 差异明细前 200 行 + 每页水印；写 EXPORT:* 审计（失败即导出失败）。 */
  async reportPdf(runId: string, scopedSupplierId?: string): Promise<ReconPdfExport> {
    const { tenantId, userId } = currentContext();
    const run = await this.repo.findRunById(runId, tenantId);
    if (run === null) throw new AppError("RESOURCE_NOT_FOUND", 404);
    // W5 §4.1：supplier 会话只能取自己绑定供应商的 run（不一致按 404，不外泄存在性）。
    if (scopedSupplierId !== undefined && run.supplierId !== scopedSupplierId) {
      throw new AppError("RESOURCE_NOT_FOUND", 404);
    }
    const { items } = await this.repo.listDiffs({
      tenantId,
      runId: run.id,
      page: 1,
      pageSize: PDF_DETAIL_LIMIT,
    });
    const totals = summarizeRuleStats({
      declaredTotalCents: run.declaredTotalCents,
      attendanceBaseTotalCents: run.attendanceBaseTotalCents,
      ruleStats: await this.repo.ruleStatsForRun(run.id, tenantId),
    });
    const summary: ReconSummary = {
      runId: run.id,
      supplierId: run.supplierId,
      period: run.period,
      ...totals,
    };
    const [tenantName, supplierName] = await Promise.all([
      this.repo.tenantName(tenantId),
      this.repo.supplierName(run.supplierId, tenantId),
    ]);
    const exportId = randomUUID();
    const body = await renderReconReportPdf({
      tenantName: tenantName ?? "",
      supplierName: supplierName ?? "",
      summary,
      diffs: items.map((r) => toDiffRow(r)),
      exportedBy: userId,
      exportedAt: new Date(),
      exportId,
    });
    await this.recordExport(EXPORT_ACTIONS.RECON_REPORT_PDF, exportId, { runId: run.id });
    return { body, filename: `recon-report-${run.period}-${run.id.slice(0, 8)}.pdf`, exportId };
  }

  /** 导出审计（D10）：resource_id=exportId；写入失败直接抛出（fail-closed，不留无痕导出）。 */
  private async recordExport(action: AuditAction, exportId: string, payload: Record<string, unknown>): Promise<void> {
    await this.security.record({ action, resourceType: "ReconController", resourceId: exportId, payload });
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

  private async resolveRun(
    query: Pick<ResolvedReconDiffQuery, "supplierId" | "period" | "runId">,
    tenantId: string,
  ): Promise<ReconRunRecord> {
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
