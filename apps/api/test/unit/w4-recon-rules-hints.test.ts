// apps/api/test/unit/w4-recon-rules-hints.test.ts —— W4 提示类规则 R-02 / R-05 / R-06 / R-07 / R-08 触发与不触发
import { describe, expect, it } from "vitest";
import { evaluateRecon, type ReconEvaluateInput } from "../../src/modules/recon/recon-engine.js";
import { summarizeRecon } from "../../src/modules/recon/recon-summary.js";
import type { ReconDiffDraft } from "../../src/modules/recon/recon-types.js";
import { att, PERIOD, ruleOverride, ts } from "./w4-recon-fixtures.js";

type Item = ReconEvaluateInput["items"][number];

function run(items: readonly Item[], attendances: ReconEvaluateInput["attendances"], extra: Partial<ReconEvaluateInput> = {}) {
  return evaluateRecon({ period: PERIOD, items, attendances, ...extra });
}

function only(items: readonly Item[], attendances: ReconEvaluateInput["attendances"], ruleCode: string, extra: Partial<ReconEvaluateInput> = {}) {
  return run(items, attendances, extra).diffs.filter((d) => d.ruleCode === ruleCode);
}

describe("R-02 重复申报（提示类）", () => {
  it("同日多行：保留首行（createdAt, id 升序），其余每行一条差异，delta 0", () => {
    const items = [
      ts("t1", "W1", "2026-03-02", 16, 2000, { createdAt: "2026-03-02T08:00:00.000Z" }),
      ts("t2", "W1", "2026-03-02", 8, 2000, { createdAt: "2026-03-02T09:00:00.000Z" }),
    ];
    const r02 = only(items, [att("W1", "2026-03-02", 16)], "R-02");
    expect(r02).toHaveLength(1);
    expect(r02[0]).toMatchObject({
      itemId: "t2",
      workerId: "W1",
      workDate: "2026-03-02",
      amountDeltaCents: 0,
      detail: { duplicateOf: "t1", rowCount: 2, timesheetHalfSteps: 8 },
    });
  });

  it("三行同日 → 2 条；单行不触发", () => {
    const rows = [
      ts("t1", "W1", "2026-03-02", 4, 2000, { createdAt: "2026-03-02T08:00:00.000Z" }),
      ts("t2", "W1", "2026-03-02", 4, 2000, { createdAt: "2026-03-02T09:00:00.000Z" }),
      ts("t3", "W1", "2026-03-02", 4, 2000, { createdAt: "2026-03-02T10:00:00.000Z" }),
    ];
    const r02 = only(rows, [att("W1", "2026-03-02", 16)], "R-02");
    expect(r02.map((d) => d.itemId)).toEqual(["t2", "t3"]);
    expect(r02.every((d) => d.detail.rowCount === 3 && d.detail.duplicateOf === "t1")).toBe(true);
    expect(only([ts("t1", "W1", "2026-03-02")], [att("W1", "2026-03-02")], "R-02")).toEqual([]);
  });
});

describe("R-05 金额不一致（提示类）", () => {
  it("申报金额 ≠ 单价 × 工时（Money 口径）：触发，delta 0，不影响净额", () => {
    const items = [ts("t1", "W1", "2026-03-02", 16, 2000, { amountCents: 16500 })];
    const result = run(items, [att("W1", "2026-03-02", 16)]);
    expect(result.diffs).toHaveLength(1);
    expect(result.diffs[0]).toMatchObject({
      ruleCode: "R-05",
      itemId: "t1",
      amountDeltaCents: 0,
      detail: { declaredAmountCents: 16500, expectedAmountCents: 16000 },
    });
    expect(result.summary).toMatchObject({ declaredTotalCents: 16500, attendanceBaseTotalCents: 16500, deltaNetCents: 0, balanced: true });
  });

  it("金额一致不触发；半分位按 Money 银行家舍入（2205 分 × 15 步长 = 16538）", () => {
    expect(only([ts("t1", "W1", "2026-03-02", 16, 2000)], [att("W1", "2026-03-02", 16)], "R-05")).toEqual([]);
    const exact = ts("t1", "W1", "2026-03-02", 15, 2205, { amountCents: 16538 });
    expect(only([exact], [att("W1", "2026-03-02", 15)], "R-05")).toEqual([]);
    const offByOne = ts("t1", "W1", "2026-03-02", 15, 2205, { amountCents: 16537 });
    const r05 = only([offByOne], [att("W1", "2026-03-02", 15)], "R-05");
    expect(r05[0]?.detail).toEqual({ declaredAmountCents: 16537, expectedAmountCents: 16538 });
  });
});

describe("R-06 跨期申报（提示类）", () => {
  it("work_date 所属月 ≠ period：触发，delta 0", () => {
    const row = ts("t1", "W1", "2026-02-28", 16, 2000, { period: "2026-03" });
    const r06 = only([row], [att("W1", "2026-02-28", 16)], "R-06");
    expect(r06).toHaveLength(1);
    expect(r06[0]).toMatchObject({ itemId: "t1", amountDeltaCents: 0, detail: { period: "2026-03", workDate: "2026-02-28" } });
  });

  it("同月不触发", () => {
    expect(only([ts("t1", "W1", "2026-03-31")], [att("W1", "2026-03-31")], "R-06")).toEqual([]);
  });
});

describe("R-07 单日工时超限（提示类）", () => {
  it("申报或考勤超过 12h（24 步长）：触发，delta 0，item_id 取首行申报（无申报为 null）", () => {
    const both = only([ts("t1", "W1", "2026-03-02", 26, 2000)], [att("W1", "2026-03-02", 26)], "R-07");
    expect(both).toHaveLength(1);
    expect(both[0]).toMatchObject({
      itemId: "t1",
      amountDeltaCents: 0,
      detail: { timesheetHalfSteps: 26, attendanceHalfSteps: 26, maxHoursHalfSteps: 24 },
    });
    const attOver = only([ts("t1", "W1", "2026-03-02", 16, 2000)], [att("W1", "2026-03-02", 26)], "R-07");
    expect(attOver[0]?.detail).toEqual({ timesheetHalfSteps: 16, attendanceHalfSteps: 26, maxHoursHalfSteps: 24 });
    const noAtt = only([ts("t1", "W1", "2026-03-02", 25, 2000)], [], "R-07");
    expect(noAtt[0]).toMatchObject({ itemId: "t1", detail: { timesheetHalfSteps: 25, attendanceHalfSteps: null } });
    const attOnly = only([], [att("W1", "2026-03-02", 26)], "R-07");
    expect(attOnly[0]).toMatchObject({ itemId: null, detail: { timesheetHalfSteps: 0, attendanceHalfSteps: 26 } });
  });

  it("等于阈值不触发；阈值可配置（16 步长）", () => {
    expect(only([ts("t1", "W1", "2026-03-02", 24, 2000)], [att("W1", "2026-03-02", 24)], "R-07")).toEqual([]);
    const rules = [ruleOverride("R-07", true, { maxHoursHalfSteps: 16 })];
    expect(only([ts("t1", "W1", "2026-03-02", 16, 2000)], [att("W1", "2026-03-02", 16)], "R-07", { storedRules: rules })).toEqual([]);
    const over = only([ts("t1", "W1", "2026-03-02", 17, 2000)], [att("W1", "2026-03-02", 17)], "R-07", { storedRules: rules });
    expect(over[0]?.detail).toEqual({ timesheetHalfSteps: 17, attendanceHalfSteps: 17, maxHoursHalfSteps: 16 });
  });
});

describe("R-08 单价异常（提示类）", () => {
  it("低于下限 1000 / 高于上限 10000：触发；边界值不触发", () => {
    const low = only([ts("t1", "W1", "2026-03-02", 16, 900)], [att("W1", "2026-03-02", 16)], "R-08");
    expect(low).toHaveLength(1);
    expect(low[0]).toMatchObject({
      itemId: "t1",
      amountDeltaCents: 0,
      detail: { rateCents: 900, minRateCents: 1000, maxRateCents: 10000, prevRateCents: null, deviationPercent: 30 },
    });
    const high = only([ts("t1", "W1", "2026-03-02", 16, 11000)], [att("W1", "2026-03-02", 16)], "R-08");
    expect(high[0]?.detail.rateCents).toBe(11000);
    for (const boundary of [1000, 10000]) {
      expect(only([ts("t1", "W1", "2026-03-02", 16, boundary)], [att("W1", "2026-03-02", 16)], "R-08")).toEqual([]);
    }
  });

  it("较上一账期偏离 > 30%：触发（涨跌都算，严格大于）；正好 30% 不触发", () => {
    const prevRates = { W1: 2000 };
    const up = only([ts("t1", "W1", "2026-03-02", 16, 2700)], [att("W1", "2026-03-02", 16)], "R-08", { prevRates });
    expect(up).toHaveLength(1);
    expect(up[0]?.detail).toEqual({ rateCents: 2700, minRateCents: 1000, maxRateCents: 10000, prevRateCents: 2000, deviationPercent: 30 });
    const down = only([ts("t1", "W1", "2026-03-02", 16, 1300)], [att("W1", "2026-03-02", 16)], "R-08", { prevRates });
    expect(down).toHaveLength(1);
    for (const rate of [2600, 1400, 2000]) {
      expect(only([ts("t1", "W1", "2026-03-02", 16, rate)], [att("W1", "2026-03-02", 16)], "R-08", { prevRates })).toEqual([]);
    }
  });

  it("关闭环比 / 上期单价为 0：不做环比；自定义上下限生效", () => {
    const prevRates = { W1: 2000 };
    const noCompare = [ruleOverride("R-08", true, { comparePreviousPeriod: false })];
    expect(only([ts("t1", "W1", "2026-03-02", 16, 2700)], [att("W1", "2026-03-02", 16)], "R-08", { prevRates, storedRules: noCompare })).toEqual([]);
    expect(only([ts("t1", "W1", "2026-03-02", 16, 2000)], [att("W1", "2026-03-02", 16)], "R-08", { prevRates: { W1: 0 } })).toEqual([]);
    const custom = [ruleOverride("R-08", true, { minRateCents: 1500, maxRateCents: 3000 })];
    expect(only([ts("t1", "W1", "2026-03-02", 16, 1400)], [att("W1", "2026-03-02", 16)], "R-08", { storedRules: custom })).toHaveLength(1);
    expect(only([ts("t1", "W1", "2026-03-02", 16, 3200)], [att("W1", "2026-03-02", 16)], "R-08", { storedRules: custom })).toHaveLength(1);
    expect(only([ts("t1", "W1", "2026-03-02", 16, 2000)], [att("W1", "2026-03-02", 16)], "R-08", { storedRules: custom })).toEqual([]);
  });
});

describe("提示类叠加与净额守恒", () => {
  it("提示类可与金额类同日叠加，所有提示类 delta 恒 0，汇总 balanced", () => {
    // 同一天：重复行 + 金额不一致 + 超限 + 单价异常 + 跨期 → 全部提示类叠加，金额类只 R-01 一条
    const items = [
      ts("t1", "W1", "2026-02-28", 26, 900, { period: "2026-03", amountCents: 99999, createdAt: "2026-02-28T08:00:00.000Z" }),
      ts("t2", "W1", "2026-02-28", 8, 900, { period: "2026-03", createdAt: "2026-02-28T09:00:00.000Z" }),
    ];
    const result = run(items, [att("W1", "2026-02-28", 16)]);
    const codes = new Set(result.diffs.map((d) => d.ruleCode));
    expect([...codes].sort()).toEqual(["R-01", "R-02", "R-05", "R-06", "R-07", "R-08"]);
    const amountDiffs = result.diffs.filter((d) => ["R-01", "R-03", "R-04"].includes(d.ruleCode));
    expect(amountDiffs).toHaveLength(1);
    for (const diff of result.diffs) {
      if (diff.ruleCode !== "R-01") expect(diff.amountDeltaCents).toBe(0);
    }
    expect(result.summary.balanced).toBe(true);
    expect(result.summary.declaredTotalCents - result.summary.attendanceBaseTotalCents).toBe(result.summary.deltaNetCents);
  });

  it("汇总拒绝提示类非零 delta（防御性断言）", () => {
    const bad: ReconDiffDraft = { ruleCode: "R-02", workerId: "W1", workDate: "2026-03-02", itemId: "t2", amountDeltaCents: 100, detail: {} };
    expect(() => summarizeRecon({ declaredTotalCents: 0, attendanceBaseTotalCents: 0, diffs: [bad] })).toThrow("HINT_RULE_DELTA_NONZERO: R-02");
  });
});
