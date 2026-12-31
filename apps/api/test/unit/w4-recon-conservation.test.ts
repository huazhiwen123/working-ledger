// apps/api/test/unit/w4-recon-conservation.test.ts —— W4 净额守恒恒等式（200 行随机合成数据 + 边界场景）
import { describe, expect, it } from "vitest";
import { evaluateRecon, type ReconEvaluation } from "../../src/modules/recon/recon-engine.js";
import { sumCents, hoursAmountCents } from "../../src/modules/recon/rules/rule-amount.js";
import { ruleOverride, ts } from "./w4-recon-fixtures.js";
import type { ReconAttendance, ReconTimesheetItem } from "../../src/modules/recon/recon-types.js";

const PERIOD = "2026-03";
const AMOUNT_RULES = ["R-01", "R-03", "R-04"];

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rand: () => number, values: readonly T[]): T {
  const value = values[Math.floor(rand() * values.length)];
  if (value === undefined) throw new Error("PICK_EMPTY");
  return value;
}

function workerName(n: number): string {
  return `W${String(n).padStart(2, "0")}`;
}

interface Dataset {
  items: ReconTimesheetItem[];
  attendances: ReconAttendance[];
  prevRates: Record<string, number>;
}

/** 合成 200 行申报：随机工时/单价/重复/金额错/跨期，叠加考勤（相等、不等、0 工时、缺失、仅考勤日）。 */
function buildDataset(seed: number, rowCount: number): Dataset {
  const rand = mulberry32(seed);
  const dates = Array.from({ length: 20 }, (_, i) => `2026-03-${String(i + 1).padStart(2, "0")}`);
  const rates = [1500, 2000, 2500, 3000, 900, 11000];
  const hoursPool = [4, 8, 12, 16, 16, 17, 20, 24, 26];
  const items: ReconTimesheetItem[] = [];
  for (let i = 0; i < rowCount; i += 1) {
    const workerId = workerName(1 + Math.floor(rand() * 12));
    const workDate = pick(rand, dates);
    const hoursHalfStep = pick(rand, hoursPool);
    const rateCents = pick(rand, rates);
    let amountCents = hoursAmountCents(rateCents, hoursHalfStep);
    if (rand() < 0.08) amountCents += 500; // R-05 金额不一致
    const period = rand() < 0.04 ? "2026-02" : workDate.slice(0, 7); // R-06 跨期
    const createdAt = new Date(Date.UTC(2026, 2, 31, 0, i)).toISOString();
    items.push({ id: `T${String(i + 1).padStart(4, "0")}`, workerId, period, workDate, hoursHalfStep, rateCents, amountCents, createdAt });
  }
  const attendances: ReconAttendance[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const key = `${item.workerId}|${item.workDate}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const roll = rand();
    if (roll < 0.65) {
      const delta = pick(rand, [-2, -1, 0, 0, 1, 2]);
      attendances.push({ workerId: item.workerId, workDate: item.workDate, hoursHalfStep: Math.max(0, item.hoursHalfStep + delta) });
    } else if (roll < 0.72) {
      attendances.push({ workerId: item.workerId, workDate: item.workDate, hoursHalfStep: 0 });
    }
  }
  for (let i = 0; i < 15; i += 1) {
    const workerId = workerName(1 + Math.floor(rand() * 12));
    const workDate = pick(rand, dates);
    const key = `${workerId}|${workDate}`;
    if (seen.has(key)) continue;
    seen.add(key);
    attendances.push({ workerId, workDate, hoursHalfStep: pick(rand, [0, 8, 16, 20]) });
  }
  const prevRates: Record<string, number> = {};
  for (let w = 1; w <= 12; w += 1) prevRates[workerName(w)] = pick(rand, [1500, 2000, 2500, 3000]);
  return { items, attendances, prevRates };
}

function runDataset(data: Dataset, extra?: Parameters<typeof evaluateRecon>[0]["storedRules"]): ReconEvaluation {
  const input: Parameters<typeof evaluateRecon>[0] = {
    period: PERIOD,
    items: data.items,
    attendances: data.attendances,
    prevRates: data.prevRates,
  };
  if (extra !== undefined) input.storedRules = extra;
  return evaluateRecon(input);
}

function assertInvariants(data: Dataset, result: ReconEvaluation): void {
  const { diffs, summary } = result;
  expect(summary.balanced).toBe(true);
  const declared = Number(sumCents(data.items.map((i) => i.amountCents)).cents);
  expect(summary.declaredTotalCents).toBe(declared);
  const amountDiffs = diffs.filter((d) => AMOUNT_RULES.includes(d.ruleCode));
  const deltaSum = Number(sumCents(amountDiffs.map((d) => d.amountDeltaCents)).cents);
  expect(summary.deltaNetCents).toBe(deltaSum);
  expect(summary.declaredTotalCents - summary.attendanceBaseTotalCents).toBe(summary.deltaNetCents);
  expect(summary.diffCount).toBe(diffs.length);
  for (const diff of diffs) {
    if (!AMOUNT_RULES.includes(diff.ruleCode)) expect(diff.amountDeltaCents).toBe(0);
  }
  for (const stat of summary.byRule) {
    const own = diffs.filter((d) => d.ruleCode === stat.ruleCode);
    expect(stat.count).toBe(own.length);
    expect(stat.deltaCents).toBe(Number(sumCents(own.map((d) => d.amountDeltaCents)).cents));
  }
  const dayKeys = amountDiffs.map((d) => `${d.workerId}|${d.workDate}`);
  expect(new Set(dayKeys).size).toBe(dayKeys.length);
  for (const diff of amountDiffs) {
    if (diff.ruleCode === "R-01") {
      expect(diff.amountDeltaCents).toBe(Number(diff.detail.declaredAmountCents) - Number(diff.detail.baseAmountCents));
    } else if (diff.ruleCode === "R-03") {
      expect(diff.detail.baseAmountCents).toBe(0);
      expect(diff.amountDeltaCents).toBe(diff.detail.declaredAmountCents);
    } else {
      expect(diff.itemId).toBeNull();
      expect(diff.amountDeltaCents).toBe(-Number(diff.detail.baseAmountCents));
    }
  }
}

describe("守恒恒等式：申报合计 − 考勤基准合计 = 差异净额", () => {
  it("6 组种子 × 200 行随机合成数据：恒等式成立、8 条规则全部命中、结果确定可复现", () => {
    const hit = new Set<string>();
    for (let seed = 1; seed <= 6; seed += 1) {
      const data = buildDataset(seed, 200);
      expect(data.items).toHaveLength(200);
      const result = runDataset(data);
      assertInvariants(data, result);
      expect(runDataset(data)).toEqual(result);
      for (const diff of result.diffs) hit.add(diff.ruleCode);
    }
    expect([...hit].sort()).toEqual(["R-01", "R-02", "R-03", "R-04", "R-05", "R-06", "R-07", "R-08"]);
  });

  it("容差 2 步长 / 金额类规则全部停用：恒等式仍成立", () => {
    for (let seed = 1; seed <= 3; seed += 1) {
      const data = buildDataset(seed, 200);
      const tolerant = runDataset(data, [ruleOverride("R-01", true, { toleranceHalfSteps: 2 })]);
      assertInvariants(data, tolerant);

      const disabled = runDataset(data, [ruleOverride("R-01", false), ruleOverride("R-03", false), ruleOverride("R-04", false)]);
      assertInvariants(data, disabled);
      expect(disabled.diffs.filter((d) => AMOUNT_RULES.includes(d.ruleCode))).toEqual([]);
      expect(disabled.summary.deltaNetCents).toBe(0);
      expect(disabled.summary.declaredTotalCents).toBe(disabled.summary.attendanceBaseTotalCents);
    }
  });

  it("边界：工时相等但金额不一致（R-05）→ 基准 = 申报，净额 0，守恒", () => {
    const item = ts("t1", "W1", "2026-03-02", 16, 2000, { amountCents: 16500 });
    const result = evaluateRecon({ period: PERIOD, items: [item], attendances: [{ workerId: "W1", workDate: "2026-03-02", hoursHalfStep: 16 }] });
    expect(result.diffs.map((d) => d.ruleCode)).toEqual(["R-05"]);
    expect(result.summary).toMatchObject({ declaredTotalCents: 16500, attendanceBaseTotalCents: 16500, deltaNetCents: 0, balanced: true });
  });

  it("边界：容差内不报 R-01 的多行异价日 → 基准 = 当日申报，净额 0，守恒", () => {
    const items = [
      ts("t1", "W1", "2026-03-02", 8, 2000, { createdAt: "2026-03-02T08:00:00.000Z" }),
      ts("t2", "W1", "2026-03-02", 8, 2500, { createdAt: "2026-03-02T09:00:00.000Z" }),
    ];
    const result = evaluateRecon({
      period: PERIOD,
      items,
      attendances: [{ workerId: "W1", workDate: "2026-03-02", hoursHalfStep: 16 }],
      storedRules: [ruleOverride("R-01", true, { toleranceHalfSteps: 1 })],
    });
    expect(result.diffs.map((d) => d.ruleCode)).toEqual(["R-02"]);
    expect(result.summary).toMatchObject({ declaredTotalCents: 18000, attendanceBaseTotalCents: 18000, deltaNetCents: 0, balanced: true });
  });
});
