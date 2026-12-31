// packages/shared/src/state-machine.ts —— 代码 5-3（人工逐行复核 #2）
// 以 schema.prisma 的 DisputeStatus 枚举为准（OPEN / EVIDENCE / ESCALATED / CLOSED）；
// 规范代码 5-3 已于 2026-12-31 回写同步，旧稿 RESPONDED / CONFIRMED 已废弃。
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
