// packages/shared/src/state-machine.ts —— 代码 5-3（人工逐行复核 #2）
// 以 schema.prisma 的 DisputeStatus 枚举为准；规范代码 5-3 使用 RESPONDED/CONFIRMED，
// 与表 6-4 枚举不一致，W6 启用争议状态机前须同步修订规范原文，不得静默扩枚举。
import { AppError } from "./errors.js";
import { DisputeStatus } from "./enums.js";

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
