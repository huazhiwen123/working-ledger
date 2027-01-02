// apps/api/src/modules/billing/plans.ts —— 三档套餐价目（W7 D1/D11 默认草案）
// 价目为默认草案（999 / 1,999 / 2,999 元/月），业务确认后只改本文件常量，不改结构与迁移；
// subscription.amount_cents 为建单时价目快照，后续调价不影响已建订阅单；W7 不做套餐功能配额门禁。
import type { PlanCode } from "@wl/shared";

export interface PlanDefinition {
  readonly planCode: PlanCode;
  readonly name: string;
  readonly monthlyAmountCents: bigint;
}

export const PLANS: readonly [PlanDefinition, PlanDefinition, PlanDefinition] = [
  { planCode: "BASIC", name: "基础版", monthlyAmountCents: 99900n },
  { planCode: "STANDARD", name: "标准版", monthlyAmountCents: 199900n },
  { planCode: "PRO", name: "专业版", monthlyAmountCents: 299900n },
];

export function findPlan(planCode: string): PlanDefinition | undefined {
  return PLANS.find((p) => p.planCode === planCode);
}

/** GET /v1/billing/plans 出参：金额以整数分（number）输出，与 W4/W5/W6 视图层口径一致。 */
export interface PlanView {
  planCode: string;
  name: string;
  monthlyAmountCents: number;
}

export function toPlanViews(): PlanView[] {
  return PLANS.map((p) => ({ planCode: p.planCode, name: p.name, monthlyAmountCents: Number(p.monthlyAmountCents) }));
}
