// apps/api/src/modules/recon/rules/rule-hints.ts —— 提示类规则 R-02 / R-05 / R-06 / R-07 / R-08（纯函数，不碰 DB）
// 口径见 docs/W4差异比对设计方案.md §5.2 / §5.3：提示类可与金额类同日叠加，amount_delta_cents 恒为 0。
import type { ReconDiffDraft, ReconTimesheetItem } from "../recon-types.js";
import type { RuleConfigByCode } from "./rule-registry.js";
import { hoursAmountCents, timesheetHalfSteps, type DayBucket } from "./rule-amount.js";

/** R-02 重复申报：同日多行时保留首行（createdAt, id 升序），其余每行各出一条差异。 */
export function evaluateR02(bucket: DayBucket): ReconDiffDraft[] {
  const first = bucket.rows[0];
  if (first === undefined || bucket.rows.length <= 1) return [];
  return bucket.rows.slice(1).map((row) => ({
    ruleCode: "R-02",
    workerId: bucket.workerId,
    workDate: bucket.workDate,
    itemId: row.id,
    amountDeltaCents: 0,
    detail: {
      duplicateOf: first.id,
      rowCount: bucket.rows.length,
      timesheetHalfSteps: row.hoursHalfStep,
    },
  }));
}

/** R-05 金额不一致：申报金额 ≠ 单价 × 工时（按分、Money.mulRate 口径）。 */
export function evaluateR05(row: ReconTimesheetItem): ReconDiffDraft | null {
  const expectedAmountCents = hoursAmountCents(row.rateCents, row.hoursHalfStep);
  if (row.amountCents === expectedAmountCents) return null;
  return {
    ruleCode: "R-05",
    workerId: row.workerId,
    workDate: row.workDate,
    itemId: row.id,
    amountDeltaCents: 0,
    detail: { declaredAmountCents: row.amountCents, expectedAmountCents },
  };
}

/** R-06 跨期申报：work_date 所属 YYYY-MM ≠ 申报账期 period。 */
export function evaluateR06(row: ReconTimesheetItem): ReconDiffDraft | null {
  if (row.period === row.workDate.slice(0, 7)) return null;
  return {
    ruleCode: "R-06",
    workerId: row.workerId,
    workDate: row.workDate,
    itemId: row.id,
    amountDeltaCents: 0,
    detail: { period: row.period, workDate: row.workDate },
  };
}

/** R-07 单日工时超限：Σ申报半时步长 或 考勤半时步长 > 阈值（默认 24 = 12h）。 */
export function evaluateR07(bucket: DayBucket, config: RuleConfigByCode["R-07"]): ReconDiffDraft | null {
  const tsHalf = timesheetHalfSteps(bucket.rows);
  const attHalf = bucket.attendance?.hoursHalfStep ?? null;
  const overTimesheet = tsHalf > config.maxHoursHalfSteps;
  const overAttendance = attHalf !== null && attHalf > config.maxHoursHalfSteps;
  if (!overTimesheet && !overAttendance) return null;
  return {
    ruleCode: "R-07",
    workerId: bucket.workerId,
    workDate: bucket.workDate,
    itemId: bucket.rows[0]?.id ?? null,
    amountDeltaCents: 0,
    detail: {
      timesheetHalfSteps: tsHalf,
      attendanceHalfSteps: attHalf,
      maxHoursHalfSteps: config.maxHoursHalfSteps,
    },
  };
}

function isDeviated(rateCents: number, prevRateCents: number, deviationPercent: number): boolean {
  // |本单价 − 上单价| / 上单价 > 阈值 → 整数比较（无浮点）
  return Math.abs(rateCents - prevRateCents) * 100 > deviationPercent * prevRateCents;
}

/** R-08 单价异常：低于下限 / 高于上限 / 较上一账期偏离 > 阈值（仅 prevRate > 0 时判断）。 */
export function evaluateR08(
  row: ReconTimesheetItem,
  config: RuleConfigByCode["R-08"],
  prevRateCents: number | null,
): ReconDiffDraft | null {
  const belowMin = row.rateCents < config.minRateCents;
  const aboveMax = row.rateCents > config.maxRateCents;
  const prev = prevRateCents !== null && prevRateCents > 0 ? prevRateCents : null;
  const deviated =
    config.comparePreviousPeriod &&
    prev !== null &&
    isDeviated(row.rateCents, prev, config.deviationPercent);
  if (!belowMin && !aboveMax && !deviated) return null;
  return {
    ruleCode: "R-08",
    workerId: row.workerId,
    workDate: row.workDate,
    itemId: row.id,
    amountDeltaCents: 0,
    detail: {
      rateCents: row.rateCents,
      minRateCents: config.minRateCents,
      maxRateCents: config.maxRateCents,
      prevRateCents: prev,
      deviationPercent: config.deviationPercent,
    },
  };
}
