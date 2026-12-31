// apps/api/test/unit/w4-recon-fixtures.ts —— W4 规则层单测共用夹具：申报行 / 考勤 / 规则覆盖构造
import { hoursAmountCents } from "../../src/modules/recon/rules/rule-amount.js";
import type { StoredRuleRow } from "../../src/modules/recon/rules/rule-registry.js";
import type { ReconAttendance, ReconTimesheetItem } from "../../src/modules/recon/recon-types.js";

export const PERIOD = "2026-03";
const DEFAULT_CREATED_AT = "2026-03-31T00:00:00.000Z";

/** 构造申报行：默认 8h（16 半时步长）、单价 20 元、金额按 W3 口径算好；period 默认取 workDate 所属月。 */
export function ts(
  id: string,
  workerId: string,
  workDate: string,
  hoursHalfStep = 16,
  rateCents = 2000,
  extra: Partial<ReconTimesheetItem> = {},
): ReconTimesheetItem {
  return {
    id,
    workerId,
    period: workDate.slice(0, 7),
    workDate,
    hoursHalfStep,
    rateCents,
    amountCents: hoursAmountCents(rateCents, hoursHalfStep),
    createdAt: DEFAULT_CREATED_AT,
    ...extra,
  };
}

export function att(workerId: string, workDate: string, hoursHalfStep = 16): ReconAttendance {
  return { workerId, workDate, hoursHalfStep };
}

/** DB 规则覆盖行（recon_rule）；config 为覆盖片段即可（引擎内部与默认值合并）。 */
export function ruleOverride(code: string, enabled: boolean, config: unknown = {}): StoredRuleRow {
  return { code, enabled, config };
}
