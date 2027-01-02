// packages/shared/src/state-machine.ts —— 代码 5-3（人工逐行复核 #2）
// 以 schema.prisma 的 DisputeStatus 枚举为准（OPEN / EVIDENCE / ESCALATED / CLOSED）；
// 规范代码 5-3 已于 2026-12-31 回写同步，旧稿 RESPONDED / CONFIRMED 已废弃。
import { AppError } from "./errors.js";
import { DisputeStatus, SubscriptionStatus } from "./enums.js";

export type DisputeState = (typeof DisputeStatus)[keyof typeof DisputeStatus];

export const DISPUTE_FLOW: Readonly<Record<DisputeState, readonly DisputeState[]>> = {
  [DisputeStatus.OPEN]: [DisputeStatus.EVIDENCE, DisputeStatus.CLOSED],
  [DisputeStatus.EVIDENCE]: [DisputeStatus.ESCALATED, DisputeStatus.CLOSED],
  [DisputeStatus.ESCALATED]: [DisputeStatus.CLOSED],
  [DisputeStatus.CLOSED]: [],
};

/** 前端用它决定按钮显隐；后端用它兜底校验。 */
export function canTransition(from: DisputeState, to: DisputeState): boolean {
  return DISPUTE_FLOW[from].includes(to);
}

export function assertDisputeTransition(from: DisputeState, to: DisputeState): void {
  if (!canTransition(from, to)) {
    throw new AppError("STATE_TRANSITION_ILLEGAL", 409, { from, to });
  }
}

// ── 订阅状态机（W7 D3）───────────────────────────────────────────────
// 以 schema.prisma 的 SubscriptionStatus 枚举为准（PENDING / PAID / CANCELLED）：
// PENDING → PAID（支付回调，金额=预收额）/ CANCELLED（工厂管理员手动撤单）；PAID / CANCELLED 为 W7 终态。
// 续费 = 下一账期新建 PENDING 单（(tenant_id, period) 唯一键放行），不自动续费、不自动扣款。

export type SubscriptionState = (typeof SubscriptionStatus)[keyof typeof SubscriptionStatus];

export const SUBSCRIPTION_FLOW: Readonly<Record<SubscriptionState, readonly SubscriptionState[]>> = {
  [SubscriptionStatus.PENDING]: [SubscriptionStatus.PAID, SubscriptionStatus.CANCELLED],
  [SubscriptionStatus.PAID]: [],
  [SubscriptionStatus.CANCELLED]: [],
};

export function canSubscriptionTransition(from: SubscriptionState, to: SubscriptionState): boolean {
  return SUBSCRIPTION_FLOW[from].includes(to);
}

/** 统一抛 409 STATE_TRANSITION_ILLEGAL；W7 服务层封装补 detail.reason=SUBSCRIPTION_TRANSITION_ILLEGAL。 */
export function assertSubscriptionTransition(from: SubscriptionState, to: SubscriptionState): void {
  if (!canSubscriptionTransition(from, to)) {
    throw new AppError("STATE_TRANSITION_ILLEGAL", 409, { from, to });
  }
}
