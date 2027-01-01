// apps/api/src/modules/recon/recon-mappers.ts —— 服务层纯映射/校验辅助（从 recon.service.ts 拆出，控制单文件 ≤300 行）
import { AppError } from "@wl/shared";
import { RULE_DEFAULT_CONFIGS, ruleMeta, type EffectiveRuleSettings } from "./rules/rule-registry.js";
import type { RuleCode, RuleType } from "./recon-types.js";
import type { HistoryResponseRecord, ReconDiffRecord } from "./recon-records.js";
import type { ReconDiffRow, ReconRuleView } from "./dto/recon.dto.js";

export const MAX_RECON_ROWS = 10_000;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function assertReconSize(timesheetCount: number, attendanceCount: number): void {
  if (timesheetCount > MAX_RECON_ROWS || attendanceCount > MAX_RECON_ROWS) {
    throw new AppError("VALIDATION_FAILED", 422, {
      reason: "RECON_TOO_LARGE",
      message: "单次比对上限 10,000 条申报 + 10,000 条考勤",
    });
  }
}

export function toDiffRow(record: ReconDiffRecord, historyResponded = false): ReconDiffRow {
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
    respondedAt: record.respondedAt,
    respondRemark: record.respondRemark,
    historyResponded,
    detail,
  };
}

function historyKey(workerId: string, workDate: string, ruleCode: string): string {
  return `${workerId}|${workDate}|${ruleCode}`;
}

/** D6：历史 run 已响应（ACCEPTED/DISPUTED）的同 (worker, work_date, rule_code) 在当前清单标 historyResponded。 */
export function attachHistory(
  records: readonly ReconDiffRecord[],
  history: readonly HistoryResponseRecord[],
): ReconDiffRow[] {
  const keys = new Set(history.map((h) => historyKey(h.workerId, h.workDate, h.ruleCode)));
  return records.map((r) => toDiffRow(r, keys.has(historyKey(r.workerId, r.workDate, r.ruleCode))));
}

export function toRuleView<K extends RuleCode>(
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
