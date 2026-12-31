// apps/api/src/modules/recon/recon-summary.ts —— 净额守恒汇总（§9）：申报合计 / 考勤基准合计 / 差异净额 / 按规则统计
// 汇总、CSV 导出、PDF 报告同源调用本文件，不各自重算；金额全程 Money（整数分）。
import { Money } from "@wl/shared";
import type { ReconDiffDraft, RuleCode, RuleType } from "./recon-types.js";
import { RULE_META, ruleMeta } from "./rules/rule-registry.js";

export interface RuleStat {
  ruleCode: RuleCode;
  name: string;
  type: RuleType;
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

/** 纯函数：给定当日申报合计、考勤基准合计与差异草稿，产出守恒汇总。 */
export function summarizeRecon(input: {
  declaredTotalCents: number;
  attendanceBaseTotalCents: number;
  diffs: readonly ReconDiffDraft[];
}): ReconTotals {
  const stats = new Map<RuleCode, { count: number; delta: Money }>();
  for (const meta of RULE_META) stats.set(meta.code, { count: 0, delta: Money.zero() });
  for (const diff of input.diffs) {
    assertDeltaAllowed(diff);
    const entry = stats.get(diff.ruleCode);
    if (entry === undefined) throw new Error(`RULE_CODE_UNKNOWN: ${diff.ruleCode}`);
    entry.count += 1;
    entry.delta = entry.delta.add(toMoney(diff.amountDeltaCents));
  }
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
  return {
    declaredTotalCents: input.declaredTotalCents,
    attendanceBaseTotalCents: input.attendanceBaseTotalCents,
    deltaNetCents: Number(deltaNet.cents),
    diffCount: input.diffs.length,
    byRule,
    balanced: deltaNet.equals(expected),
  };
}
