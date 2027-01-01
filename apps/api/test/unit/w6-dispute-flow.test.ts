// apps/api/test/unit/w6-dispute-flow.test.ts —— 争议状态流转封装（不改共享 DISPUTE_FLOW）
import { describe, expect, it } from "vitest";
import { DisputeStatus, type DisputeState } from "@wl/shared";
import { assertDisputeFlow, assertDisputeSweep } from "../../src/modules/dispute/dispute-flow.js";

const { OPEN, EVIDENCE, ESCALATED, CLOSED } = DisputeStatus;

describe("W6 assertDisputeFlow 合法跃迁", () => {
  it("举证与关闭路径 6 条合法（含 EVIDENCE 自环）", () => {
    const legal: Array<[DisputeState, DisputeState]> = [
      [OPEN, EVIDENCE],
      [OPEN, CLOSED],
      [EVIDENCE, EVIDENCE],
      [EVIDENCE, CLOSED],
      [EVIDENCE, ESCALATED],
      [ESCALATED, CLOSED],
    ];
    for (const [from, to] of legal) {
      expect(() => { assertDisputeFlow(from, to); }, `${from}->${to}`).not.toThrow();
    }
  });

  it("sweep 路径 2 条合法（OPEN / EVIDENCE → ESCALATED）", () => {
    expect(() => { assertDisputeSweep(OPEN); }).not.toThrow();
    expect(() => { assertDisputeSweep(EVIDENCE); }).not.toThrow();
  });
});

describe("W6 非法跃迁全矩阵", () => {
  it("HTTP 路径非法跃迁统一 409 + detail.reason=DISPUTE_TRANSITION_ILLEGAL", () => {
    const illegal: Array<[DisputeState, DisputeState]> = [
      [OPEN, OPEN], [OPEN, ESCALATED],
      [EVIDENCE, OPEN],
      [ESCALATED, OPEN], [ESCALATED, EVIDENCE], [ESCALATED, ESCALATED],
      [CLOSED, OPEN], [CLOSED, EVIDENCE], [CLOSED, ESCALATED], [CLOSED, CLOSED],
    ];
    for (const [from, to] of illegal) {
      let caught: { code?: string; httpStatus?: number; detail?: Record<string, unknown> } = {};
      try {
        assertDisputeFlow(from, to);
      } catch (e) {
        caught = e as typeof caught;
      }
      expect(caught.code, `${from}->${to}`).toBe("STATE_TRANSITION_ILLEGAL");
      expect(caught.httpStatus).toBe(409);
      expect(caught.detail).toEqual({ reason: "DISPUTE_TRANSITION_ILLEGAL", from, to });
    }
  });

  it("sweep 路径 ESCALATED / CLOSED 不可再升级", () => {
    for (const from of [ESCALATED, CLOSED]) {
      let caught: { detail?: Record<string, unknown> } = {};
      try {
        assertDisputeSweep(from);
      } catch (e) {
        caught = e as typeof caught;
      }
      expect(caught.detail).toEqual({ reason: "DISPUTE_TRANSITION_ILLEGAL", from, to: ESCALATED });
    }
  });
});
