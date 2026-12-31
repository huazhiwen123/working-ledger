// apps/api/src/modules/recon/recon-summary.ts —— 净额守恒汇总（§9）：申报合计 / 考勤基准合计 / 差异净额 / 按规则统计
// 汇总、CSV 导出、PDF 报告、GET summary、GET runs/:runId 同源调用本文件，不各自重算；金额全程 Money（整数分）。
import { Money } from "@wl/shared";
import type { ReconDiffDraft, RuleCode, RuleType } from "./recon-types.js";
import { RULE_META, isRuleCode, ruleMeta } from "./rules/rule-registry.js";

export interface RuleStat {
  ruleCode: RuleCode;
  name: string;
  type: RuleType;
  count: number;
  deltaCents: number;
}

/** 按规则聚合的输入项（来自内存差异草稿或 DB groupBy 结果）。 */
export interface RuleStatAggregate {
  ruleCode: string;
  count: number;
  deltaCents: number;
}

export interface ReconTotals {
  declaredTotalCents: number;
  attendanceBaseTotalCents: number;
  deltaNetCents: number;
  diffCount: number;
  /** 8 条规则全量（未命中 count 0），顺序固定 R-01—R-08 */
  byRule: RuleStat[];
  /** 恒等式校验：申报合计 − 考勤基准合计 = 差异净额 */
  balanced: boolean;
}

function toMoney(cents: number): Money {
  return Money.fromCents(BigInt(cents));
}

function assertDeltaAllowed(diff: ReconDiffDraft): void {
  if (ruleMeta(diff.ruleCode).type === "HINT" && diff.amountDeltaCents !== 0) {
    throw new Error(`HINT_RULE_DELTA_NONZERO: ${diff.ruleCode}`);
  }
}

function emptyStats(): Map<RuleCode, { count: number; delta: Money }> {
  const stats = new Map<RuleCode, { count: number; delta: Money }>();
  for (const meta of RULE_META) stats.set(meta.code, { count: 0, delta: Money.zero() });
  return stats;
}

function accumulate(
  stats: Map<RuleCode, { count: number; delta: Money }>,
  ruleCode: string,
  count: number,
  deltaCents: number,
): void {
  if (!isRuleCode(ruleCode)) throw new Error(`RULE_CODE_UNKNOWN: ${ruleCode}`);
  const entry = stats.get(ruleCode);
  if (entry === undefined) throw new Error(`RULE_CODE_UNKNOWN: ${ruleCode}`);
  entry.count += count;
  entry.delta = entry.delta.add(toMoney(deltaCents));
}

/**
 * 纯函数：由「申报合计 + 考勤基准合计 + 按规则聚合」产出守恒汇总（内存草稿与 DB 落库结果共用）。
 * 恒等式 `申报合计 − 考勤基准合计 = 差异净额`；`balanced` 为实算比较，不是硬编码 true。
 */
export function summarizeRuleStats(input: {
  declaredTotalCents: number;
  attendanceBaseTotalCents: number;
  ruleStats: readonly RuleStatAggregate[];
}): ReconTotals {
  const stats = emptyStats();
  for (const item of input.ruleStats) accumulate(stats, item.ruleCode, item.count, item.deltaCents);
  let deltaNet = Money.zero();
  for (const entry of stats.values()) deltaNet = deltaNet.add(entry.delta);
  const byRule: RuleStat[] = RULE_META.map((meta) => {
    const entry = stats.get(meta.code);
    return {
      ruleCode: meta.code,
      name: meta.name,
      type: meta.type,
      count: entry?.count ?? 0,
      deltaCents: Number(entry?.delta.cents ?? 0n),
    };
  });
  const expected = toMoney(input.declaredTotalCents).sub(toMoney(input.attendanceBaseTotalCents));
  const diffCount = input.ruleStats.reduce((sum, item) => sum + item.count, 0);
  return {
    declaredTotalCents: input.declaredTotalCents,
    attendanceBaseTotalCents: input.attendanceBaseTotalCents,
    deltaNetCents: Number(deltaNet.cents),
    diffCount,
    byRule,
    balanced: deltaNet.equals(expected),
  };
}

/** 纯函数：给定当日申报合计、考勤基准合计与差异草稿，产出守恒汇总。 */
export function summarizeRecon(input: {
  declaredTotalCents: number;
  attendanceBaseTotalCents: number;
  diffs: readonly ReconDiffDraft[];
}): ReconTotals {
  const aggregates = new Map<RuleCode, { count: number; deltaCents: number }>();
  for (const diff of input.diffs) {
    assertDeltaAllowed(diff);
    const current = aggregates.get(diff.ruleCode) ?? { count: 0, deltaCents: 0 };
    current.count += 1;
    current.deltaCents += diff.amountDeltaCents;
    aggregates.set(diff.ruleCode, current);
  }
  const ruleStats: RuleStatAggregate[] = [...aggregates.entries()].map(([ruleCode, v]) => ({
    ruleCode,
    count: v.count,
    deltaCents: v.deltaCents,
  }));
  return summarizeRuleStats({
    declaredTotalCents: input.declaredTotalCents,
    attendanceBaseTotalCents: input.attendanceBaseTotalCents,
    ruleStats,
  });
}
