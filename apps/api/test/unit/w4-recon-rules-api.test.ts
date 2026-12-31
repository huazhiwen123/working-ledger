// apps/api/test/unit/w4-recon-rules-api.test.ts —— W4 接口层规则配置：GET /rules 生效值合并 + PATCH /rules/:code 校验与 upsert
import { describe, expect, it } from "vitest";
import {
  caught,
  makeReconService,
  run,
  TENANT_ID,
} from "./w4-recon-fake-repo.js";

describe("W4 GET /v1/recon/rules：8 条规则生效值 = 默认值 + 租户覆盖", () => {
  it("无覆盖：全部启用 + 默认 config，按 R-01—R-08 固定顺序", async () => {
    const { service, repo } = makeReconService();
    const { rules } = await run(() => service.getRules());
    expect(rules.map((r) => r.code)).toEqual(["R-01", "R-02", "R-03", "R-04", "R-05", "R-06", "R-07", "R-08"]);
    expect(rules.every((r) => r.enabled)).toBe(true);
    expect(rules[0]).toEqual({
      code: "R-01",
      name: "工时不一致",
      type: "AMOUNT",
      enabled: true,
      config: { toleranceHalfSteps: 0 },
      defaults: { toleranceHalfSteps: 0 },
    });
    expect(rules[7]).toEqual({
      code: "R-08",
      name: "单价异常",
      type: "HINT",
      enabled: true,
      config: { minRateCents: 1000, maxRateCents: 10000, deviationPercent: 30, comparePreviousPeriod: true },
      defaults: { minRateCents: 1000, maxRateCents: 10000, deviationPercent: 30, comparePreviousPeriod: true },
    });
    expect(repo.ruleRows).toEqual([]);
  });

  it("租户覆盖：enabled 与部分 config 片段与默认值合并后返回", async () => {
    const { service, repo } = makeReconService();
    repo.ruleRows = [
      { code: "R-07", enabled: false, config: { maxHoursHalfSteps: 20 } },
      { code: "R-08", enabled: true, config: { deviationPercent: 50 } },
    ];
    const { rules } = await run(() => service.getRules());
    const byCode = Object.fromEntries(rules.map((r) => [r.code, r]));
    expect(byCode["R-07"]).toMatchObject({
      enabled: false,
      config: { maxHoursHalfSteps: 20 },
      defaults: { maxHoursHalfSteps: 24 },
    });
    expect(byCode["R-08"]).toMatchObject({
      enabled: true,
      config: { minRateCents: 1000, maxRateCents: 10000, deviationPercent: 50, comparePreviousPeriod: true },
    });
    expect(byCode["R-01"]).toMatchObject({ enabled: true, config: { toleranceHalfSteps: 0 } });
  });
});

describe("W4 PATCH /v1/recon/rules/:code：配置合并与生效值", () => {
  it("只改 enabled（新规则）：config 落默认值，返回生效值", async () => {
    const { service, repo } = makeReconService();
    const view = await run(() => service.patchRule("R-03", { enabled: false }));
    expect(view).toEqual({
      code: "R-03",
      name: "有申报无考勤",
      type: "AMOUNT",
      enabled: false,
      config: {},
      defaults: {},
    });
    expect(repo.upserted).toEqual([{ tenantId: TENANT_ID, code: "R-03", enabled: false, config: {} }]);
  });

  it("config 覆盖片段与已有配置 + 默认值合并：只改传入字段，enabled 保持不变", async () => {
    const { service, repo } = makeReconService();
    repo.ruleRows = [
      {
        code: "R-08",
        enabled: false,
        config: { minRateCents: 800, maxRateCents: 9000, deviationPercent: 20, comparePreviousPeriod: false },
      },
    ];
    const view = await run(() => service.patchRule("R-08", { config: { deviationPercent: 40 } }));
    expect(view).toMatchObject({
      enabled: false,
      config: { minRateCents: 800, maxRateCents: 9000, deviationPercent: 40, comparePreviousPeriod: false },
    });
    expect(repo.upserted).toEqual([
      {
        tenantId: TENANT_ID,
        code: "R-08",
        enabled: false,
        config: { minRateCents: 800, maxRateCents: 9000, deviationPercent: 40, comparePreviousPeriod: false },
      },
    ]);
  });

  it("新规则只传部分 config：与默认值合并；enabled 默认 true", async () => {
    const { service } = makeReconService();
    const view = await run(() => service.patchRule("R-08", { config: { minRateCents: 800 } }));
    expect(view).toMatchObject({
      enabled: true,
      config: { minRateCents: 800, maxRateCents: 10000, deviationPercent: 30, comparePreviousPeriod: true },
      defaults: { minRateCents: 1000, maxRateCents: 10000, deviationPercent: 30, comparePreviousPeriod: true },
    });
    const rules = (await run(() => service.getRules())).rules;
    expect(rules.find((r) => r.code === "R-08")?.config).toMatchObject({ minRateCents: 800 });
  });
});

describe("W4 PATCH /v1/recon/rules/:code：非法 code / config 拒绝", () => {
  it("enabled 与 config 同时改：一起落库", async () => {
    const { service, repo } = makeReconService();
    const view = await run(() => service.patchRule("R-01", { enabled: true, config: { toleranceHalfSteps: 1 } }));
    expect(view).toMatchObject({ enabled: true, config: { toleranceHalfSteps: 1 } });
    expect(repo.ruleRows).toEqual([{ code: "R-01", enabled: true, config: { toleranceHalfSteps: 1 } }]);
  });

  it("非法 code：422 RULE_CODE_INVALID，不 upsert", async () => {
    const { service, repo } = makeReconService();
    const err = await caught(run(() => service.patchRule("R-99", { enabled: false })));
    expect(err.code).toBe("VALIDATION_FAILED");
    expect(err.httpStatus).toBe(422);
    expect(err.detail).toMatchObject({ reason: "RULE_CODE_INVALID" });
    expect(repo.upserted).toEqual([]);
  });

  it("非法 config（越界 / 上下限倒置 / 未知键 / 类型错）：422 RULE_CONFIG_INVALID，不 upsert", async () => {
    const { service, repo } = makeReconService();
    const bad: Array<[string, Record<string, unknown>]> = [
      ["R-01", { toleranceHalfSteps: -1 }],
      ["R-01", { toleranceHalfSteps: 1.5 }],
      ["R-07", { maxHoursHalfSteps: 0 }],
      ["R-08", { minRateCents: 1000, maxRateCents: 500 }],
      ["R-08", { deviationPercent: 101 }],
      ["R-08", { unknownKey: 1 }],
      ["R-02", { toleranceHalfSteps: 0 }],
    ];
    for (const [code, config] of bad) {
      const err = await caught(run(() => service.patchRule(code, { config })));
      expect(err.httpStatus).toBe(422);
      expect(err.detail).toMatchObject({ reason: "RULE_CONFIG_INVALID" });
    }
    expect(repo.upserted).toEqual([]);
  });
});
