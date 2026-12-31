import { describe, expect, it } from "vitest";
import { AppError, ERR, ok } from "./errors.js";
import { DisputeStatus, PermCode, ROLE_PERMS, RoleCode } from "./enums.js";
import { assertDisputeTransition, canTransition } from "./state-machine.js";

describe("状态机与权限默认拒绝", () => {
  it("只接受以 schema 枚举定义的合法跃迁", () => {
    expect(canTransition(DisputeStatus.OPEN, DisputeStatus.EVIDENCE)).toBe(true);
    expect(canTransition(DisputeStatus.EVIDENCE, DisputeStatus.ESCALATED)).toBe(true);
    expect(() => {
      assertDisputeTransition(DisputeStatus.OPEN, DisputeStatus.ESCALATED);
    }).toThrowError(AppError);
    try {
      assertDisputeTransition(DisputeStatus.CLOSED, DisputeStatus.OPEN);
    } catch (e) {
      const err = e as AppError;
      expect(err.code).toBe("STATE_TRANSITION_ILLEGAL");
      expect(err.httpStatus).toBe(409);
      expect(err.message).toBe("STATE_TRANSITION_ILLEGAL");
    }
  });

  it("角色权限表默认拒绝：操作员不可写账单、供应商不可读账单、个人无工厂权限", () => {
    expect(ROLE_PERMS[RoleCode.OPERATOR]).not.toContain(PermCode.BILLING_WRITE);
    expect(ROLE_PERMS[RoleCode.SUPPLIER]).not.toContain(PermCode.BILLING_READ);
    expect(ROLE_PERMS[RoleCode.INDIVIDUAL]).toEqual([]);
    expect(ROLE_PERMS["unknown_role"]).toBeUndefined();
  });

  it("AppError.message 只放 code，Result 包装不泄漏自然语言", () => {
    const e = new AppError("PERM_DENIED", 403);
    expect(e.message).toBe("PERM_DENIED");
    expect(ERR.PERM_DENIED).toBe(2002);
    expect(ok({ id: "1" })).toEqual({ ok: true, data: { id: "1" } });
  });
});
