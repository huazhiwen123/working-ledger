// apps/api/src/modules/dispute/dispute-flow.ts —— 争议状态流转封装（不改共享 state-machine.ts）
// 共享 DISPUTE_FLOW 作为基础；本封装补充 ① 追加证据自环 EVIDENCE→EVIDENCE；
// ② sweep 的 OPEN/EVIDENCE→ESCALATED（仅超期条件更新路径可达，供应商举证不可达）。
import { AppError, DisputeStatus, canTransition, type DisputeState } from "@wl/shared";

function illegal(from: DisputeState, to: DisputeState): never {
  throw new AppError("STATE_TRANSITION_ILLEGAL", 409, {
    reason: "DISPUTE_TRANSITION_ILLEGAL",
    from,
    to,
  });
}

/** HTTP 动作（举证/关闭）的统一跃迁校验；非法统一映射 409 + detail.reason。 */
export function assertDisputeFlow(from: DisputeState, to: DisputeState): void {
  if (from === DisputeStatus.EVIDENCE && to === DisputeStatus.EVIDENCE) return;
  if (!canTransition(from, to)) illegal(from, to);
}

/** 超期 sweep 专用：仅 OPEN / EVIDENCE 可升级为 ESCALATED；ESCALATED / CLOSED 不可再升。 */
export function assertDisputeSweep(from: DisputeState): void {
  if (from !== DisputeStatus.OPEN && from !== DisputeStatus.EVIDENCE) {
    illegal(from, DisputeStatus.ESCALATED);
  }
}
