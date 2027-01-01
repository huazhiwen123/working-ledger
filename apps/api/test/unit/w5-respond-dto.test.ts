// apps/api/test/unit/w5-respond-dto.test.ts —— 差异响应 DTO 契约（W5 §5 表：action / remark / ≤100）
import { describe, expect, it } from "vitest";
import {
  ReconRespondBatchDto,
  ReconRespondDto,
} from "../../src/modules/recon/dto/recon.dto.js";

const ID = "55555555-5555-4555-8555-555555555551";

describe("W5 差异响应 DTO（单条）", () => {
  it("ACCEPT 可省略 remark；DISPUTE 带 remark 解析通过；remark 去首尾空白", () => {
    expect(ReconRespondDto.parse({ action: "ACCEPT" })).toEqual({ action: "ACCEPT" });
    expect(ReconRespondDto.parse({ action: "DISPUTE", remark: "  工时不符  " })).toEqual({
      action: "DISPUTE",
      remark: "工时不符",
    });
  });

  it("action 仅 ACCEPT / DISPUTE；remark 空串或超 500 字拒绝；多余字段被剥离", () => {
    for (const bad of ["accept", "RESOLVE", "", 1, null]) {
      expect(() => ReconRespondDto.parse({ action: bad })).toThrow();
    }
    expect(() => ReconRespondDto.parse({ action: "ACCEPT", remark: "   " })).toThrow();
    expect(() => ReconRespondDto.parse({ action: "DISPUTE", remark: "长".repeat(501) })).toThrow();
    const parsed = ReconRespondDto.parse({ action: "ACCEPT", supplierId: "intruder" });
    expect(parsed).not.toHaveProperty("supplierId");
  });
});

describe("W5 差异响应 DTO（批量）", () => {
  it("仅 ACCEPT；1—100 条；重复 id 留给服务层 422 DUPLICATE_DIFF_IDS", () => {
    expect(ReconRespondBatchDto.parse({ diffIds: [ID], action: "ACCEPT" })).toEqual({
      diffIds: [ID],
      action: "ACCEPT",
    });
    expect(() => ReconRespondBatchDto.parse({ diffIds: [], action: "ACCEPT" })).toThrow();
    expect(() => ReconRespondBatchDto.parse({ diffIds: Array.from({ length: 101 }, () => ID), action: "ACCEPT" })).toThrow();
    expect(() => ReconRespondBatchDto.parse({ diffIds: [ID], action: "DISPUTE" })).toThrow();
    expect(() => ReconRespondBatchDto.parse({ diffIds: ["not-uuid"], action: "ACCEPT" })).toThrow();
  });
});
