// apps/api/src/modules/recon/recon-engine.ts —— W4 比对引擎入口（纯函数，不碰 DB）
// 口径见 docs/W4差异比对设计方案.md §5（R-01—R-08）、§9（净额守恒）。
// 输入：某 (tenant, supplier, period) 的申报明细 + 该账期考勤 + 上一账期参考单价 + 已存规则覆盖。
// 输出：差异草稿（确定性排序）+ 守恒汇总（申报合计 / 考勤基准合计 / 差异净额 / 按规则统计）。
import { Money } from "@wl/shared";
import type { ReconAttendance, ReconDiffDraft, ReconTimesheetItem } from "./recon-types.js";
import { summarizeRecon, type ReconTotals } from "./recon-summary.js";
import {
  evaluateR01,
  evaluateR03,
  evaluateR04,
  groupDays,
  sumCents,
  workerReferenceRates,
  type DayBucket,
} from "./rules/rule-amount.js";
import { evaluateR02, evaluateR05, evaluateR06, evaluateR07, evaluateR08 } from "./rules/rule-hints.js";
import {
  resolveRuleConfigs,
  type EffectiveRuleSettings,
  type StoredRuleRow,
} from "./rules/rule-registry.js";

const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface ReconEvaluateInput {
  /** YYYY-MM；调用方按 (supplier, period) 取数后传入 */
  period: string;
  items: readonly ReconTimesheetItem[];
  attendances: readonly ReconAttendance[];
  /** 上一账期该工人参考单价（分），R-08 环比用；缺省不做环比 */
  prevRates?: Readonly<Record<string, number>>;
  /** DB 中已保存的规则覆盖（recon_rule 行）；缺省全部规则启用 + 默认配置 */
  storedRules?: readonly StoredRuleRow[];
}

export interface ReconEvaluation {
  diffs: ReconDiffDraft[];
  summary: ReconTotals;
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function compareDiffs(a: ReconDiffDraft, b: ReconDiffDraft): number {
  return (
    compareText(a.ruleCode, b.ruleCode) ||
    compareText(a.workDate, b.workDate) ||
    compareText(a.workerId, b.workerId) ||
    compareText(a.itemId ?? "", b.itemId ?? "")
  );
}

/**
 * 金额类规则对单个 (worker, work_date) 的互斥覆盖，返回该日「考勤基准金额（分）」：
 * - 两边都有：R-01 触发 → 基准 = 考勤工时 × 首行单价；未触发（容差内）或 R-01 停用 → 基准 = 当日申报合计；
 * - 仅申报：R-03 触发 → 基准 0；R-03 停用 → 基准 = 当日申报合计（不再计差，保持守恒）；
 * - 仅考勤：R-04 触发（考勤 > 0）→ 基准 = 考勤工时 × 参考单价；否则 0。
 */
function applyAmountRules(
  bucket: DayBucket,
  dayDeclared: Money,
  settings: EffectiveRuleSettings,
  workerRates: ReadonlyMap<string, number>,
  diffs: ReconDiffDraft[],
): number {
  const hasRows = bucket.rows.length > 0;
  const att = bucket.attendance;
  if (hasRows && att !== null) {
    if (settings["R-01"].enabled) {
      const result = evaluateR01(bucket, settings["R-01"].config);
      if (result !== null) {
        diffs.push(result.diff);
        return result.baseCents;
      }
    }
    return Number(dayDeclared.cents);
  }
  if (hasRows) {
    if (settings["R-03"].enabled) {
      const result = evaluateR03(bucket);
      if (result !== null) {
        diffs.push(result.diff);
        return result.baseCents;
      }
    }
    return Number(dayDeclared.cents);
  }
  if (att !== null && att.hoursHalfStep > 0 && settings["R-04"].enabled) {
    const result = evaluateR04(bucket, workerRates.get(bucket.workerId));
    if (result !== null) {
      diffs.push(result.diff);
      return result.baseCents;
    }
  }
  return 0;
}

function applyHintRules(
  bucket: DayBucket,
  settings: EffectiveRuleSettings,
  prevRates: Readonly<Record<string, number>>,
  diffs: ReconDiffDraft[],
): void {
  if (settings["R-02"].enabled) diffs.push(...evaluateR02(bucket));
  if (settings["R-07"].enabled) {
    const diff = evaluateR07(bucket, settings["R-07"].config);
    if (diff !== null) diffs.push(diff);
  }
  for (const row of bucket.rows) {
    if (settings["R-05"].enabled) {
      const diff = evaluateR05(row);
      if (diff !== null) diffs.push(diff);
    }
    if (settings["R-06"].enabled) {
      const diff = evaluateR06(row);
      if (diff !== null) diffs.push(diff);
    }
    if (settings["R-08"].enabled) {
      const diff = evaluateR08(row, settings["R-08"].config, prevRates[row.workerId] ?? null);
      if (diff !== null) diffs.push(diff);
    }
  }
}

export function evaluateRecon(input: ReconEvaluateInput): ReconEvaluation {
  if (!PERIOD_PATTERN.test(input.period)) throw new RangeError(`INVALID_PERIOD: ${input.period}`);
  const settings = resolveRuleConfigs(input.storedRules ?? []);
  const buckets = groupDays(input.items, input.attendances);
  const workerRates = workerReferenceRates(input.items);
  const prevRates = input.prevRates ?? {};
  const diffs: ReconDiffDraft[] = [];
  let declaredTotal = Money.zero();
  let baseTotal = Money.zero();
  for (const bucket of buckets) {
    const dayDeclared = sumCents(bucket.rows.map((row) => row.amountCents));
    declaredTotal = declaredTotal.add(dayDeclared);
    const baseCents = applyAmountRules(bucket, dayDeclared, settings, workerRates, diffs);
    baseTotal = baseTotal.add(Money.fromCents(BigInt(baseCents)));
    applyHintRules(bucket, settings, prevRates, diffs);
  }
  const summary = summarizeRecon({
    declaredTotalCents: Number(declaredTotal.cents),
    attendanceBaseTotalCents: Number(baseTotal.cents),
    diffs,
  });
  return { diffs: [...diffs].sort(compareDiffs), summary };
}
