// apps/api/src/modules/recon/rules/rule-registry.ts —— R-01—R-08 元数据、默认配置、config 校验与生效值合并
// 口径见 docs/W4差异比对设计方案.md §5（草案，全部待业务确认；默认值即草案值）。
import { z } from "zod";
import type { RuleCode, RuleType } from "../recon-types.js";

export interface RuleMeta {
  code: RuleCode;
  name: string;
  type: RuleType;
}

export const RULE_META: readonly RuleMeta[] = [
  { code: "R-01", name: "工时不一致", type: "AMOUNT" },
  { code: "R-02", name: "重复申报", type: "HINT" },
  { code: "R-03", name: "有申报无考勤", type: "AMOUNT" },
  { code: "R-04", name: "有考勤无申报", type: "AMOUNT" },
  { code: "R-05", name: "金额不一致", type: "HINT" },
  { code: "R-06", name: "跨期申报", type: "HINT" },
  { code: "R-07", name: "单日工时超限", type: "HINT" },
  { code: "R-08", name: "单价异常", type: "HINT" },
];

export const RULE_CODES: readonly RuleCode[] = RULE_META.map((m) => m.code);

export function ruleMeta(code: RuleCode): RuleMeta {
  const found = RULE_META.find((m) => m.code === code);
  if (found === undefined) throw new Error(`RULE_CODE_UNKNOWN: ${code}`);
  return found;
}

/** 与 ck_hours_half_step 上限一致（24h = 48 步长） */
export const MAX_DAY_HALF_STEPS = 48;
const MAX_RATE_CENTS = 1_000_000;

export interface Rule01Config {
  toleranceHalfSteps: number;
}
export interface Rule07Config {
  maxHoursHalfSteps: number;
}
export interface Rule08Config {
  minRateCents: number;
  maxRateCents: number;
  deviationPercent: number;
  comparePreviousPeriod: boolean;
}
export type EmptyRuleConfig = Record<string, never>;

export interface RuleConfigByCode {
  "R-01": Rule01Config;
  "R-02": EmptyRuleConfig;
  "R-03": EmptyRuleConfig;
  "R-04": EmptyRuleConfig;
  "R-05": EmptyRuleConfig;
  "R-06": EmptyRuleConfig;
  "R-07": Rule07Config;
  "R-08": Rule08Config;
}

export interface RuleSetting<C> {
  enabled: boolean;
  config: C;
}

export type EffectiveRuleSettings = { [K in RuleCode]: RuleSetting<RuleConfigByCode[K]> };

const emptyConfigSchema = z.strictObject({});

const r08Schema = z
  .strictObject({
    minRateCents: z.number().int().min(0).max(MAX_RATE_CENTS),
    maxRateCents: z.number().int().min(0).max(MAX_RATE_CENTS),
    deviationPercent: z.number().int().min(0).max(100),
    comparePreviousPeriod: z.boolean(),
  })
  .refine((c) => c.maxRateCents >= c.minRateCents, { error: "maxRateCents 必须 ≥ minRateCents" });

export const RULE_CONFIG_SCHEMAS: Record<RuleCode, z.ZodType<RuleConfigByCode[RuleCode]>> = {
  "R-01": z.strictObject({ toleranceHalfSteps: z.number().int().min(0).max(MAX_DAY_HALF_STEPS) }),
  "R-02": emptyConfigSchema,
  "R-03": emptyConfigSchema,
  "R-04": emptyConfigSchema,
  "R-05": emptyConfigSchema,
  "R-06": emptyConfigSchema,
  "R-07": z.strictObject({ maxHoursHalfSteps: z.number().int().min(1).max(MAX_DAY_HALF_STEPS) }),
  "R-08": r08Schema,
};

export const RULE_DEFAULT_CONFIGS: { [K in RuleCode]: RuleConfigByCode[K] } = {
  "R-01": { toleranceHalfSteps: 0 },
  "R-02": {},
  "R-03": {},
  "R-04": {},
  "R-05": {},
  "R-06": {},
  "R-07": { maxHoursHalfSteps: 24 },
  "R-08": { minRateCents: 1000, maxRateCents: 10000, deviationPercent: 30, comparePreviousPeriod: true },
};

export function isRuleCode(value: string): value is RuleCode {
  return RULE_CODES.some((code) => code === value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 校验完整配置；不合法抛 RangeError（接口层转 422 VALIDATION_FAILED）。 */
export function parseRuleConfig<K extends RuleCode>(code: K, raw: unknown): RuleConfigByCode[K] {
  const parsed = RULE_CONFIG_SCHEMAS[code].safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new RangeError(`RULE_CONFIG_INVALID: ${code}: ${issue?.message ?? "invalid"}`);
  }
  return parsed.data as RuleConfigByCode[K];
}

/** 已存配置（可只含覆盖项）与默认值合并后校验；未知键 / 类型错 / 越界一律拒绝。 */
export function mergeRuleConfig<K extends RuleCode>(code: K, stored: unknown): RuleConfigByCode[K] {
  const defaults: unknown = RULE_DEFAULT_CONFIGS[code];
  const patch = isRecord(stored) ? stored : {};
  return parseRuleConfig(code, { ...(isRecord(defaults) ? defaults : {}), ...patch });
}

export interface StoredRuleRow {
  code: string;
  enabled: boolean;
  config: unknown;
}

/** DB 中保存的规则覆盖（recon_rule 行）→ 8 条规则生效值；未保存的规则默认启用 + 默认配置。 */
export function resolveRuleConfigs(stored: readonly StoredRuleRow[] = []): EffectiveRuleSettings {
  const setting = <K extends RuleCode>(code: K): RuleSetting<RuleConfigByCode[K]> => {
    const row = stored.find((r) => r.code === code);
    return { enabled: row?.enabled ?? true, config: mergeRuleConfig(code, row?.config) };
  };
  return {
    "R-01": setting("R-01"),
    "R-02": setting("R-02"),
    "R-03": setting("R-03"),
    "R-04": setting("R-04"),
    "R-05": setting("R-05"),
    "R-06": setting("R-06"),
    "R-07": setting("R-07"),
    "R-08": setting("R-08"),
  };
}
