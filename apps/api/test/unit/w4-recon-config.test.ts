// apps/api/test/unit/w4-recon-config.test.ts —— W4 规则注册表：元数据、默认配置合并与 config 校验
import { describe, expect, it } from "vitest";
import {
  isRuleCode,
  mergeRuleConfig,
  parseRuleConfig,
  resolveRuleConfigs,
  RULE_CODES,
  RULE_CONFIG_SCHEMAS,
  RULE_DEFAULT_CONFIGS,
  RULE_META,
} from "../../src/modules/recon/rules/rule-registry.js";
import type { RuleCode } from "../../src/modules/recon/recon-types.js";

describe("规则注册表元数据", () => {
  it("8 条规则 R-01—R-08，金额类 3 条（R-01/R-03/R-04），其余提示类", () => {
    expect(RULE_CODES).toEqual(["R-01", "R-02", "R-03", "R-04", "R-05", "R-06", "R-07", "R-08"]);
    expect(RULE_META.filter((m) => m.type === "AMOUNT").map((m) => m.code)).toEqual(["R-01", "R-03", "R-04"]);
    expect(RULE_META.filter((m) => m.type === "HINT")).toHaveLength(5);
    expect(RULE_META.map((m) => m.name)).toEqual(["工时不一致", "重复申报", "有申报无考勤", "有考勤无申报", "金额不一致", "跨期申报", "单日工时超限", "单价异常"]);
    expect(isRuleCode("R-08")).toBe(true);
    expect(isRuleCode("R-09")).toBe(false);
  });

  it("每条规则默认配置都能通过自身 schema 校验", () => {
    for (const code of RULE_CODES) {
      expect(() => parseRuleConfig(code, RULE_DEFAULT_CONFIGS[code])).not.toThrow();
    }
    expect(RULE_DEFAULT_CONFIGS["R-01"]).toEqual({ toleranceHalfSteps: 0 });
    expect(RULE_DEFAULT_CONFIGS["R-07"]).toEqual({ maxHoursHalfSteps: 24 });
    expect(RULE_DEFAULT_CONFIGS["R-08"]).toEqual({ minRateCents: 1000, maxRateCents: 10000, deviationPercent: 30, comparePreviousPeriod: true });
  });
});

describe("生效配置合并", () => {
  it("无 DB 覆盖：8 条全启用 + 默认配置", () => {
    const settings = resolveRuleConfigs();
    for (const code of RULE_CODES) {
      expect(settings[code].enabled).toBe(true);
    }
    expect(settings["R-01"].config).toEqual({ toleranceHalfSteps: 0 });
    expect(settings["R-08"].config).toEqual(RULE_DEFAULT_CONFIGS["R-08"]);
  });

  it("DB 只存覆盖片段：与默认值合并；未知 code 忽略；enabled 可关", () => {
    const settings = resolveRuleConfigs([
      { code: "R-08", enabled: true, config: { deviationPercent: 50 } },
      { code: "R-01", enabled: false, config: { toleranceHalfSteps: 2 } },
      { code: "R-99", enabled: false, config: {} },
    ]);
    expect(settings["R-08"].config).toEqual({ minRateCents: 1000, maxRateCents: 10000, deviationPercent: 50, comparePreviousPeriod: true });
    expect(settings["R-01"]).toEqual({ enabled: false, config: { toleranceHalfSteps: 2 } });
    expect(settings["R-02"]).toEqual({ enabled: true, config: {} });
  });
});

describe("config 校验", () => {
  it("拒绝越界 / 类型错 / 未知键 / 上限小于下限", () => {
    const bad: Array<[RuleCode, unknown]> = [
      ["R-01", { toleranceHalfSteps: -1 }],
      ["R-01", { toleranceHalfSteps: 49 }],
      ["R-01", { toleranceHalfSteps: 1.5 }],
      ["R-01", { toleranceHalfSteps: "1" }],
      ["R-01", { toleranceHalfSteps: 0, extra: 1 }],
      ["R-07", { maxHoursHalfSteps: 0 }],
      ["R-07", { maxHoursHalfSteps: 49 }],
      ["R-02", { anything: true }],
      ["R-08", { minRateCents: 5000, maxRateCents: 4000 }],
      ["R-08", { deviationPercent: 101 }],
      ["R-08", { comparePreviousPeriod: "yes" }],
    ];
    for (const [code, config] of bad) {
      expect(() => parseRuleConfig(code, config)).toThrow(`RULE_CONFIG_INVALID: ${code}`);
    }
    expect(() => mergeRuleConfig("R-08", { minRateCents: 2000 })).not.toThrow();
    expect(mergeRuleConfig("R-08", { minRateCents: 2000 })).toEqual({
      minRateCents: 2000,
      maxRateCents: 10000,
      deviationPercent: 30,
      comparePreviousPeriod: true,
    });
    expect(Object.keys(RULE_CONFIG_SCHEMAS)).toEqual([...RULE_CODES]);
  });
});
