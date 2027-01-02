// apps/api/test/unit/w7-billing-period.test.ts —— 账期解析与边界（W7 D2）：+08:00 划界 / 跨年 / 次月窗口
import { describe, expect, it } from "vitest";
import {
  currentPeriod,
  isPeriodAllowed,
  nextPeriod,
  parsePeriod,
  periodEndExclusive,
  periodOf,
} from "../../src/modules/billing/billing-period.js";

const NOW = new Date("2027-01-10T02:00:00.000Z"); // +08:00 = 2027-01-10 10:00

describe("W7 账期解析（+08:00 划界）", () => {
  it("periodOf：UTC 16:00 边界两侧分别归属上月/次月", () => {
    expect(periodOf(new Date("2026-12-31T15:59:59.000Z"))).toBe("2026-12");
    expect(periodOf(new Date("2026-12-31T16:00:00.000Z"))).toBe("2027-01");
    expect(periodOf(new Date("2026-12-31T16:30:00.000Z"))).toBe("2027-01");
    expect(periodOf(NOW)).toBe("2027-01");
  });

  it("parsePeriod：接受 YYYY-MM，拒绝非法月份与格式", () => {
    expect(parsePeriod("2027-01")).toEqual({ year: 2027, month: 1 });
    expect(parsePeriod("2027-12")).toEqual({ year: 2027, month: 12 });
    expect(parsePeriod("2027-13")).toBeNull();
    expect(parsePeriod("2027-00")).toBeNull();
    expect(parsePeriod("2027-1")).toBeNull();
    expect(parsePeriod("202701")).toBeNull();
    expect(parsePeriod("")).toBeNull();
  });
});

describe("W7 账期边界（expires_at 派生口径）", () => {
  it("periodEndExclusive：下一自然月 1 日 00:00 +08:00 对应的 UTC 时刻", () => {
    expect(periodEndExclusive("2027-01")?.toISOString()).toBe("2027-01-31T16:00:00.000Z");
    expect(periodEndExclusive("2027-12")?.toISOString()).toBe("2027-12-31T16:00:00.000Z"); // 跨年
    expect(periodEndExclusive("2027-02")?.toISOString()).toBe("2027-02-28T16:00:00.000Z");
    expect(periodEndExclusive("2027-13")).toBeNull();
  });

  it("currentPeriod / nextPeriod：当月与次月（跨年安全）", () => {
    expect(currentPeriod(NOW)).toBe("2027-01");
    expect(nextPeriod(NOW)).toBe("2027-02");
    expect(currentPeriod(new Date("2027-12-05T02:00:00.000Z"))).toBe("2027-12");
    expect(nextPeriod(new Date("2027-12-05T02:00:00.000Z"))).toBe("2028-01");
  });
});

describe("W7 建单窗口（仅当月 / 次月）", () => {
  it("isPeriodAllowed：当月与次月放行，前后月与非法格式拒绝", () => {
    expect(isPeriodAllowed("2027-01", NOW)).toBe(true);
    expect(isPeriodAllowed("2027-02", NOW)).toBe(true);
    expect(isPeriodAllowed("2026-12", NOW)).toBe(false);
    expect(isPeriodAllowed("2027-03", NOW)).toBe(false);
    expect(isPeriodAllowed("2026-01", NOW)).toBe(false);
    expect(isPeriodAllowed("2027-13", NOW)).toBe(false);
    expect(isPeriodAllowed("", NOW)).toBe(false);
  });

  it("跨年窗口：12 月可建 12 月与次年 1 月", () => {
    const dec = new Date("2027-12-05T02:00:00.000Z");
    expect(isPeriodAllowed("2027-12", dec)).toBe(true);
    expect(isPeriodAllowed("2028-01", dec)).toBe(true);
    expect(isPeriodAllowed("2028-02", dec)).toBe(false);
  });
});
