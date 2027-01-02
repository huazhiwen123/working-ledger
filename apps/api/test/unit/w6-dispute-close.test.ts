// apps/api/test/unit/w6-dispute-close.test.ts —— W6 步骤6 关闭回写：三态可关 / diffResolved / 参数 / 非法跃迁 / 越权与并发
import { describe, expect, it } from "vitest";
import { AppError, PermCode, ROLE_PERMS, RoleCode } from "@wl/shared";
import { assertPerm } from "../../src/common/rbac.guard.js";
import {
  DIFF_ID,
  DISPUTE_ID,
  NOW,
  TENANT_ID,
  USER_ID,
  disputeRecord,
  listRow,
  makeDisputeService,
} from "./w6-dispute-fixtures.js";
import { caught, runAs } from "./w5-respond-fixtures.js";

const CLOSE = { disputeId: DISPUTE_ID, closeRemark: "  协商一致关闭  " };

function setup(over: { status?: "OPEN" | "EVIDENCE" | "ESCALATED" | "CLOSED"; diffResolved?: boolean } = {}) {
  const fx = makeDisputeService();
  fx.repo.visibleDetail = listRow({ record: disputeRecord({ status: over.status ?? "OPEN" }) });
  fx.repo.closeOutcome = { diffId: DIFF_ID, closedAt: NOW, diffResolved: over.diffResolved ?? true };
  return fx;
}

describe("W6 关闭争议：关闭结果与回写", () => {
  it("OPEN / EVIDENCE / ESCALATED 均可关：返回 CLOSED + diffResolved，关闭人/时间/去空格说明落库", async () => {
    for (const status of ["OPEN", "EVIDENCE", "ESCALATED"] as const) {
      const { service, repo } = setup({ status });
      const res = await runAs(() => service.closeDispute(CLOSE));
      expect(res).toEqual({
        disputeId: DISPUTE_ID,
        status: "CLOSED",
        diffId: DIFF_ID,
        diffResolved: true,
        closedAt: NOW.toISOString(),
      });
      expect(repo.closeInputs).toEqual([{
        tenantId: TENANT_ID,
        disputeId: DISPUTE_ID,
        closedBy: USER_ID,
        closeRemark: "协商一致关闭",
      }]);
    }
  });

  it("diff 已非 DISPUTED：只关单，diffResolved=false，不报错不改金额", async () => {
    const { service } = setup({ status: "EVIDENCE", diffResolved: false });
    const res = await runAs(() => service.closeDispute(CLOSE));
    expect(res.status).toBe("CLOSED");
    expect(res.diffResolved).toBe(false);
    expect(res.diffId).toBe(DIFF_ID);
  });
});

describe("W6 关闭争议：参数校验与非法跃迁", () => {
  it("缺理由/空白：422 CLOSE_REMARK_REQUIRED；超 500 字：422 REMARK_TOO_LONG；均不触达仓库", async () => {
    const { service, repo } = setup();
    for (const remark of [undefined, "", "   "]) {
      const err = await caught(runAs(() => service.closeDispute({ disputeId: DISPUTE_ID, closeRemark: remark })));
      expect(err).toMatchObject({ code: "VALIDATION_FAILED", httpStatus: 422, detail: { reason: "CLOSE_REMARK_REQUIRED" } });
    }
    const long = await caught(runAs(() => service.closeDispute({ disputeId: DISPUTE_ID, closeRemark: "字".repeat(501) })));
    expect(long).toMatchObject({ code: "VALIDATION_FAILED", httpStatus: 422, detail: { reason: "REMARK_TOO_LONG" } });
    expect(repo.closeInputs).toHaveLength(0);
  });

  it("结案说明含证件/手机号原文：400 PII_IN_PAYLOAD，不落库", async () => {
    const { service, repo } = setup();
    const err = await caught(runAs(() => service.closeDispute({ disputeId: DISPUTE_ID, closeRemark: "联系 13800138000" })));
    expect(err).toMatchObject({ code: "PII_IN_PAYLOAD", httpStatus: 400 });
    expect(repo.closeInputs).toHaveLength(0);
  });

  it("CLOSED 再关：409 STATE_TRANSITION_ILLEGAL + from/to，不执行条件更新", async () => {
    const { service, repo } = setup({ status: "CLOSED" });
    const err = await caught(runAs(() => service.closeDispute(CLOSE)));
    expect(err).toMatchObject({
      code: "STATE_TRANSITION_ILLEGAL",
      httpStatus: 409,
      detail: { reason: "DISPUTE_TRANSITION_ILLEGAL", from: "CLOSED", to: "CLOSED" },
    });
    expect(repo.closeInputs).toHaveLength(0);
  });
});

describe("W6 关闭争议：竞态、边界与权限", () => {
  it("并发竞态：条件更新未命中（DISPUTE_STATUS_CONFLICT）→ 重读后 409，不抛 500", async () => {
    const { service, repo } = setup({ status: "OPEN" });
    repo.closeFail = "DISPUTE_STATUS_CONFLICT";
    const err = await caught(runAs(() => service.closeDispute(CLOSE)));
    expect(err).toMatchObject({
      code: "STATE_TRANSITION_ILLEGAL",
      httpStatus: 409,
      detail: { reason: "DISPUTE_TRANSITION_ILLEGAL", to: "CLOSED" },
    });
  });

  it("他租/不存在：404 RESOURCE_NOT_FOUND + CROSS_TENANT_WRITE 审计，不执行关闭", async () => {
    const { service, repo, security } = setup();
    repo.visibleDetail = null;
    const err = await caught(runAs(() => service.closeDispute(CLOSE)));
    expect(err).toMatchObject({ code: "RESOURCE_NOT_FOUND", httpStatus: 404 });
    expect(repo.closeInputs).toHaveLength(0);
    expect(security.events).toEqual([{
      action: "CROSS_TENANT_WRITE",
      resourceType: "dispute",
      resourceId: DISPUTE_ID,
      payload: { disputeId: DISPUTE_ID, actor: USER_ID },
    }]);
  });

  it("权限：dispute.manage 仅 factory_admin / operator；supplier / individual 无权限", () => {
    expect(() => { assertPerm([PermCode.DISPUTE_MANAGE], ROLE_PERMS[RoleCode.FACTORY_ADMIN] ?? []); }).not.toThrow();
    expect(() => { assertPerm([PermCode.DISPUTE_MANAGE], ROLE_PERMS[RoleCode.OPERATOR] ?? []); }).not.toThrow();
    for (const role of [RoleCode.SUPPLIER, RoleCode.INDIVIDUAL]) {
      expect(() => { assertPerm([PermCode.DISPUTE_MANAGE], ROLE_PERMS[role] ?? []); }).toThrow(AppError);
    }
  });
});
