// apps/api/src/modules/recon/rules/rule-amount.ts —— 金额类规则 R-01 / R-03 / R-04（纯函数，不碰 DB）
// 口径见 docs/W4差异比对设计方案.md §5.2 / §5.3：每个 (worker, work_date) 只命中 R-01 / R-03 / R-04 之一（互斥覆盖）。
// 金额一律经 Money（整数分）；工时一律半时步长。
import { Money } from "@wl/shared";
import type { ReconAttendance, ReconDiffDraft, ReconTimesheetItem } from "../recon-types.js";
import type { RuleConfigByCode } from "./rule-registry.js";

export interface DayBucket {
  workerId: string;
  workDate: string;
  /** 按 (createdAt, id) 升序：首行即 R-01 参考行 */
  rows: readonly ReconTimesheetItem[];
  attendance: ReconAttendance | null;
}

export interface AmountRuleResult {
  diff: ReconDiffDraft;
  /** 考勤基准金额（分），供 §9 守恒汇总 */
  baseCents: number;
}

const R04_NO_RATE_NOTE = "无申报单价，不计金额";

function dayKey(workerId: string, workDate: string): string {
  return `${workerId}|${workDate}`;
}

function compareRowOrder(a: ReconTimesheetItem, b: ReconTimesheetItem): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

/** 按 (worker, work_date) 聚合申报行与考勤；仅考勤日也建桶（rows 为空）。 */
export function groupDays(
  items: readonly ReconTimesheetItem[],
  attendances: readonly ReconAttendance[],
): DayBucket[] {
  const attendanceByKey = new Map<string, ReconAttendance>();
  for (const att of attendances) attendanceByKey.set(dayKey(att.workerId, att.workDate), att);
  const buckets = new Map<string, { workerId: string; workDate: string; rows: ReconTimesheetItem[] }>();
  for (const item of items) {
    const key = dayKey(item.workerId, item.workDate);
    const bucket = buckets.get(key);
    if (bucket === undefined) {
      buckets.set(key, { workerId: item.workerId, workDate: item.workDate, rows: [item] });
    } else {
      bucket.rows.push(item);
    }
  }
  for (const att of attendances) {
    const key = dayKey(att.workerId, att.workDate);
    if (!buckets.has(key)) {
      buckets.set(key, { workerId: att.workerId, workDate: att.workDate, rows: [] });
    }
  }
  return [...buckets.entries()]
    .map(([key, b]) => ({
      workerId: b.workerId,
      workDate: b.workDate,
      rows: [...b.rows].sort(compareRowOrder),
      attendance: attendanceByKey.get(key) ?? null,
    }))
    .sort((a, b) => (a.workerId === b.workerId ? a.workDate.localeCompare(b.workDate) : a.workerId.localeCompare(b.workerId)));
}

/** 整数分求和（Money 累加，无浮点）。 */
export function sumCents(values: readonly number[]): Money {
  let total = Money.zero();
  for (const v of values) total = total.add(Money.fromCents(BigInt(v)));
  return total;
}

/** 单价（分）× 工时（半时步长）→ 金额（分），W3 D10 口径（Money 银行家舍入）。 */
export function hoursAmountCents(rateCents: number, hoursHalfStep: number): number {
  return Number(Money.fromCents(BigInt(rateCents)).mulRate(BigInt(hoursHalfStep), 2n).cents);
}

export function timesheetHalfSteps(rows: readonly ReconTimesheetItem[]): number {
  let total = 0;
  for (const row of rows) total += row.hoursHalfStep;
  return total;
}

function isLaterItem(a: ReconTimesheetItem, b: ReconTimesheetItem): boolean {
  if (a.workDate !== b.workDate) return a.workDate > b.workDate;
  if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt;
  return a.id > b.id;
}

/** R-04 参考单价：该工人该账期申报行按 (work_date, created_at, id) 最近一条的单价。 */
export function workerReferenceRates(items: readonly ReconTimesheetItem[]): Map<string, number> {
  const latest = new Map<string, ReconTimesheetItem>();
  for (const item of items) {
    const current = latest.get(item.workerId);
    if (current === undefined || isLaterItem(item, current)) latest.set(item.workerId, item);
  }
  const out = new Map<string, number>();
  for (const [workerId, item] of latest) out.set(workerId, item.rateCents);
  return out;
}

/** R-01 工时不一致（金额类）：两边都有且 |Σ申报 − 考勤| > 容差；delta = Σ申报 − 考勤工时 × 首行单价。 */
export function evaluateR01(bucket: DayBucket, config: RuleConfigByCode["R-01"]): AmountRuleResult | null {
  const first = bucket.rows[0];
  const att = bucket.attendance;
  if (first === undefined || att === null) return null;
  const tsHalf = timesheetHalfSteps(bucket.rows);
  if (Math.abs(tsHalf - att.hoursHalfStep) <= config.toleranceHalfSteps) return null;
  const declared = sumCents(bucket.rows.map((r) => r.amountCents));
  const baseCents = hoursAmountCents(first.rateCents, att.hoursHalfStep);
  const delta = declared.sub(Money.fromCents(BigInt(baseCents)));
  return {
    diff: {
      ruleCode: "R-01",
      workerId: bucket.workerId,
      workDate: bucket.workDate,
      itemId: first.id,
      amountDeltaCents: Number(delta.cents),
      detail: {
        timesheetHalfSteps: tsHalf,
        attendanceHalfSteps: att.hoursHalfStep,
        rateCents: first.rateCents,
        declaredAmountCents: Number(declared.cents),
        baseAmountCents: baseCents,
      },
    },
    baseCents,
  };
}

/** R-03 有申报无考勤（金额类）：无考勤记录才算；delta = Σ申报金额，基准 0。 */
export function evaluateR03(bucket: DayBucket): AmountRuleResult | null {
  const first = bucket.rows[0];
  if (first === undefined || bucket.attendance !== null) return null;
  const declared = sumCents(bucket.rows.map((r) => r.amountCents));
  const declaredCents = Number(declared.cents);
  return {
    diff: {
      ruleCode: "R-03",
      workerId: bucket.workerId,
      workDate: bucket.workDate,
      itemId: first.id,
      amountDeltaCents: declaredCents,
      detail: {
        timesheetHalfSteps: timesheetHalfSteps(bucket.rows),
        attendanceHalfSteps: null,
        declaredAmountCents: declaredCents,
        baseAmountCents: 0,
      },
    },
    baseCents: 0,
  };
}

/** R-04 有考勤无申报（金额类）：考勤工时 > 0 且无申报行；delta = −(考勤工时 × 参考单价)，无单价则 0 并记 note。 */
export function evaluateR04(bucket: DayBucket, workerRateCents: number | undefined): AmountRuleResult | null {
  const att = bucket.attendance;
  if (att === null || bucket.rows.length > 0 || att.hoursHalfStep <= 0) return null;
  const rateCents = workerRateCents ?? 0;
  const baseCents = rateCents === 0 ? 0 : hoursAmountCents(rateCents, att.hoursHalfStep);
  const detail: Record<string, unknown> = {
    attendanceHalfSteps: att.hoursHalfStep,
    timesheetHalfSteps: 0,
    rateCents,
    baseAmountCents: baseCents,
  };
  if (rateCents === 0) detail.note = R04_NO_RATE_NOTE;
  return {
    diff: {
      ruleCode: "R-04",
      workerId: bucket.workerId,
      workDate: bucket.workDate,
      itemId: null,
      amountDeltaCents: baseCents === 0 ? 0 : -baseCents,
      detail,
    },
    baseCents,
  };
}
