// apps/api/test/unit/w4-recon-rules-amount.test.ts —— W4 金额类规则 R-01 / R-03 / R-04 触发与互斥覆盖
import { describe, expect, it } from "vitest";
import { evaluateRecon } from "../../src/modules/recon/recon-engine.js";
import { att, PERIOD, ruleOverride, ts } from "./w4-recon-fixtures.js";

function run(items: Parameters<typeof evaluateRecon>[0]["items"], attendances: Parameters<typeof evaluateRecon>[0]["attendances"], storedRules?: Parameters<typeof evaluateRecon>[0]["storedRules"]) {
  const input: Parameters<typeof evaluateRecon>[0] = { period: PERIOD, items, attendances };
  if (storedRules !== undefined) input.storedRules = storedRules;
  return evaluateRecon(input);
}

describe("R-01 工时不一致（金额类）", () => {
  it("两边都有且工时差 > 0：触发，delta = Σ申报 − 考勤工时 × 首行单价", () => {
    const result = run([ts("t1", "W1", "2026-03-02", 16, 2000)], [att("W1", "2026-03-02", 15)]);
    expect(result.diffs).toHaveLength(1);
    const diff = result.diffs[0];
    expect(diff).toMatchObject({
      ruleCode: "R-01",
      workerId: "W1",
      workDate: "2026-03-02",
      itemId: "t1",
      amountDeltaCents: 1000,
      detail: {
        timesheetHalfSteps: 16,
        attendanceHalfSteps: 15,
        rateCents: 2000,
        declaredAmountCents: 16000,
        baseAmountCents: 15000,
      },
    });
    expect(result.summary).toMatchObject({
      declaredTotalCents: 16000,
      attendanceBaseTotalCents: 15000,
      deltaNetCents: 1000,
      diffCount: 1,
      balanced: true,
    });
  });

  it("工时相等：不触发，基准 = 当日申报，守恒", () => {
    const result = run([ts("t1", "W1", "2026-03-02", 16, 2000)], [att("W1", "2026-03-02", 16)]);
    expect(result.diffs).toEqual([]);
    expect(result.summary).toMatchObject({
      declaredTotalCents: 16000,
      attendanceBaseTotalCents: 16000,
      deltaNetCents: 0,
      diffCount: 0,
      balanced: true,
    });
  });
});

describe("R-01 容差与同日多行", () => {
  it("容差 1 步长：差 0.5h 不报（基准 = 申报）；差 1h 仍报", () => {
    const rules = [ruleOverride("R-01", true, { toleranceHalfSteps: 1 })];
    const within = run([ts("t1", "W1", "2026-03-02", 16, 2000)], [att("W1", "2026-03-02", 15)], rules);
    expect(within.diffs).toEqual([]);
    expect(within.summary.attendanceBaseTotalCents).toBe(16000);
    expect(within.summary.balanced).toBe(true);

    const beyond = run([ts("t1", "W1", "2026-03-02", 16, 2000)], [att("W1", "2026-03-02", 14)], rules);
    expect(beyond.diffs).toHaveLength(1);
    expect(beyond.diffs[0]?.amountDeltaCents).toBe(2000);
    expect(beyond.summary.attendanceBaseTotalCents).toBe(14000);
    expect(beyond.summary.balanced).toBe(true);
  });

  it("同日多行：按 Σ申报工时比对，参考单价取首行（createdAt, id 升序）", () => {
    const items = [
      ts("t1", "W1", "2026-03-02", 16, 2000, { createdAt: "2026-03-02T08:00:00.000Z" }),
      ts("t2", "W1", "2026-03-02", 16, 3000, { createdAt: "2026-03-02T09:00:00.000Z" }),
    ];
    const result = run(items, [att("W1", "2026-03-02", 16)]);
    const r01 = result.diffs.filter((d) => d.ruleCode === "R-01");
    expect(r01).toHaveLength(1);
    expect(r01[0]).toMatchObject({
      itemId: "t1",
      amountDeltaCents: 24000, // 40000 − 16 × 2000 / 2
      detail: { timesheetHalfSteps: 32, attendanceHalfSteps: 16, rateCents: 2000, declaredAmountCents: 40000, baseAmountCents: 16000 },
    });
    const r02 = result.diffs.filter((d) => d.ruleCode === "R-02");
    expect(r02).toHaveLength(1);
    expect(r02[0]?.amountDeltaCents).toBe(0);
    expect(result.summary).toMatchObject({ declaredTotalCents: 40000, attendanceBaseTotalCents: 16000, deltaNetCents: 24000, balanced: true });
  });
});

describe("R-03 有申报无考勤（金额类）", () => {
  it("有申报行且无考勤记录：触发，delta = Σ申报金额，基准 0", () => {
    const result = run([ts("t1", "W1", "2026-03-02", 16, 2000)], []);
    expect(result.diffs).toHaveLength(1);
    expect(result.diffs[0]).toMatchObject({
      ruleCode: "R-03",
      itemId: "t1",
      amountDeltaCents: 16000,
      detail: { timesheetHalfSteps: 16, attendanceHalfSteps: null, declaredAmountCents: 16000, baseAmountCents: 0 },
    });
    expect(result.summary).toMatchObject({ declaredTotalCents: 16000, attendanceBaseTotalCents: 0, deltaNetCents: 16000, balanced: true });
  });

  it("有考勤记录（即使 0 工时）不算 R-03：走 R-01，基准按考勤工时", () => {
    const result = run([ts("t1", "W1", "2026-03-02", 16, 2000)], [att("W1", "2026-03-02", 0)]);
    expect(result.diffs.map((d) => d.ruleCode)).toEqual(["R-01"]);
    expect(result.diffs[0]?.amountDeltaCents).toBe(16000);
    expect(result.summary).toMatchObject({ declaredTotalCents: 16000, attendanceBaseTotalCents: 0, deltaNetCents: 16000, balanced: true });
  });

  it("同日多行无考勤：Σ申报金额计一条 R-03，额外行另出 R-02（delta 0）", () => {
    const items = [
      ts("t1", "W1", "2026-03-02", 8, 2000, { createdAt: "2026-03-02T08:00:00.000Z" }),
      ts("t2", "W1", "2026-03-02", 8, 2000, { createdAt: "2026-03-02T09:00:00.000Z" }),
    ];
    const result = run(items, []);
    const r03 = result.diffs.filter((d) => d.ruleCode === "R-03");
    expect(r03).toHaveLength(1);
    expect(r03[0]).toMatchObject({ itemId: "t1", amountDeltaCents: 16000, detail: { timesheetHalfSteps: 16, attendanceHalfSteps: null } });
    expect(result.diffs.filter((d) => d.ruleCode === "R-02")).toHaveLength(1);
    expect(result.summary).toMatchObject({ declaredTotalCents: 16000, deltaNetCents: 16000, balanced: true });
  });

  it("R-03 停用：当日申报计入基准，不再计差，守恒仍成立", () => {
    const result = run([ts("t1", "W1", "2026-03-02", 16, 2000)], [], [ruleOverride("R-03", false)]);
    expect(result.diffs).toEqual([]);
    expect(result.summary).toMatchObject({ declaredTotalCents: 16000, attendanceBaseTotalCents: 16000, deltaNetCents: 0, balanced: true });
  });
});

describe("R-04 有考勤无申报（金额类）", () => {
  it("考勤 > 0 且当日无申报：参考单价取该工人账期最近一条（work_date 最近），delta 为负", () => {
    const items = [
      ts("t1", "W1", "2026-03-02", 16, 2000),
      ts("t2", "W1", "2026-03-05", 16, 2500),
    ];
    const attendances = [att("W1", "2026-03-02", 16), att("W1", "2026-03-05", 16), att("W1", "2026-03-06", 16)];
    const result = run(items, attendances);
    const r04 = result.diffs.filter((d) => d.ruleCode === "R-04");
    expect(r04).toHaveLength(1);
    expect(r04[0]).toMatchObject({
      itemId: null,
      workDate: "2026-03-06",
      amountDeltaCents: -20000, // −16 × 2500 / 2
      detail: { attendanceHalfSteps: 16, timesheetHalfSteps: 0, rateCents: 2500, baseAmountCents: 20000 },
    });
    expect(result.summary).toMatchObject({
      declaredTotalCents: 36000,
      attendanceBaseTotalCents: 56000, // 16000 + 20000（前两日两边都有，基准 = 申报）+ 20000（R-04）
      deltaNetCents: -20000,
      balanced: true,
    });
  });

  it("该工人账期无申报单价：delta 0、rateCents 0、记 note，守恒", () => {
    const result = run([], [att("W9", "2026-03-06", 16)]);
    expect(result.diffs).toHaveLength(1);
    expect(result.diffs[0]).toMatchObject({
      ruleCode: "R-04",
      itemId: null,
      amountDeltaCents: 0,
      detail: { attendanceHalfSteps: 16, timesheetHalfSteps: 0, rateCents: 0, baseAmountCents: 0, note: "无申报单价，不计金额" },
    });
    expect(result.summary).toMatchObject({ declaredTotalCents: 0, attendanceBaseTotalCents: 0, deltaNetCents: 0, balanced: true });
  });

  it("考勤 0 工时且无申报：忽略不报；R-04 停用：不报且基准 0", () => {
    const zero = run([], [att("W1", "2026-03-06", 0)]);
    expect(zero.diffs).toEqual([]);
    expect(zero.summary.balanced).toBe(true);

    const disabled = run([], [att("W1", "2026-03-06", 16)], [ruleOverride("R-04", false)]);
    expect(disabled.diffs).toEqual([]);
    expect(disabled.summary).toMatchObject({ declaredTotalCents: 0, attendanceBaseTotalCents: 0, deltaNetCents: 0, balanced: true });
  });
});

describe("金额类互斥覆盖与净额守恒", () => {
  it("每个 (worker, work_date) 只命中 R-01 / R-03 / R-04 之一，且 Σdelta = 申报合计 − 考勤基准合计", () => {
    const items = [
      ts("t1", "W1", "2026-03-02", 16, 2000), // 两边都有、工时相等 → 不报，基准 16000
      ts("t2", "W1", "2026-03-03", 16, 2000), // 两边都有、差 1h → R-01：base 14000，delta 2000
      ts("t3", "W1", "2026-03-04", 16, 2000), // 仅申报 → R-03：base 0，delta 16000
      // 2026-03-05 仅考勤 16 → R-04：参考单价取 W1 最近一条（03-04 的 2000），base 16000，delta −16000
      // 2026-03-06 仅考勤 0 → 忽略
    ];
    const attendances = [
      att("W1", "2026-03-02", 16),
      att("W1", "2026-03-03", 14),
      att("W1", "2026-03-05", 16),
      att("W1", "2026-03-06", 0),
    ];
    const result = run(items, attendances);
    expect(result.diffs.map((d) => `${d.ruleCode}@${d.workDate}`)).toEqual(["R-01@2026-03-03", "R-03@2026-03-04", "R-04@2026-03-05"]);
    const amountKeys = result.diffs.map((d) => `${d.workerId}|${d.workDate}`);
    expect(new Set(amountKeys).size).toBe(amountKeys.length);
    expect(result.summary).toMatchObject({
      declaredTotalCents: 48000,
      attendanceBaseTotalCents: 46000,
      deltaNetCents: 2000,
      diffCount: 3,
      balanced: true,
    });
    const byRule = new Map(result.summary.byRule.map((r) => [r.ruleCode, r]));
    expect(byRule.get("R-01")).toMatchObject({ count: 1, deltaCents: 2000, type: "AMOUNT" });
    expect(byRule.get("R-03")).toMatchObject({ count: 1, deltaCents: 16000, type: "AMOUNT" });
    expect(byRule.get("R-04")).toMatchObject({ count: 1, deltaCents: -16000, type: "AMOUNT" });
    expect(byRule.get("R-02")).toMatchObject({ count: 0, deltaCents: 0, type: "HINT" });
  });
});
