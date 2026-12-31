// apps/api/test/unit/rbac-ownership.test.ts —— 权限码与资源归属（应用层）
import { describe, expect, it } from "vitest";
import { AppError, PermCode, ROLE_PERMS, RoleCode } from "@wl/shared";
import { assertPerm } from "../../src/common/rbac.guard.js";
import { assertOwned } from "../../src/common/ownership.guard.js";
import { runWithContext, type RequestContext } from "../../src/common/tenant-context.js";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const ITEM_B = "33333333-3333-4333-8333-333333333333";

function ctx(tenantId: string, roles: RoleCode[] = [RoleCode.FACTORY_ADMIN]): RequestContext {
  const roleCodes = roles.flatMap((r) => [...(ROLE_PERMS[r] ?? [])]);
  return { tenantId, userId: "user-1", roleCodes, requestId: "req-1", sessionId: "sess-1" };
}

function expectStatus(fn: () => void, status: number): void {
  try {
    fn();
    throw new Error("EXPECTED_ERROR_NOT_THROWN");
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    expect((e as AppError).httpStatus).toBe(status);
  }
}

describe("权限码（P6 第 3 步）", () => {
  it("T-06 个人用户无工厂对账读权限 → 403", () => {
    expectStatus(() => { assertPerm([PermCode.BILLING_READ], ROLE_PERMS[RoleCode.INDIVIDUAL]); }, 403);
  });

  it("T-07 操作员调用账单写接口 → 403", () => {
    expectStatus(() => { assertPerm([PermCode.BILLING_WRITE], ROLE_PERMS[RoleCode.OPERATOR]); }, 403);
  });

  it("T-08 供应商账号访问账单/订阅字段 → 403", () => {
    expectStatus(() => { assertPerm([PermCode.BILLING_READ], ROLE_PERMS[RoleCode.SUPPLIER]); }, 403);
    expectStatus(() => { assertPerm([PermCode.BILLING_WRITE], ROLE_PERMS[RoleCode.SUPPLIER]); }, 403);
  });

  it("显式开放路由无权限要求；未知角色默认拒绝", () => {
    expect(() => { assertPerm([], []); }).not.toThrow();
    expectStatus(() => { assertPerm([PermCode.TIMESHEET_READ], []); }, 403);
  });
});

describe("资源归属与并发隔离（P6 第 4 步）", () => {
  const loader = (id: string, tenantId: string) =>
    Promise.resolve(id === ITEM_B && tenantId === TENANT_A ? null : { id, tenantId });

  it("T-03 跨租户读返回 404 且不泄露存在性", async () => {
    await expect(
      runWithContext(ctx(TENANT_A), () => assertOwned(loader, ITEM_B)),
    ).rejects.toMatchObject({ code: "RESOURCE_NOT_FOUND", httpStatus: 404 });
  });

  it("T-04 跨租户写同样在归属层被 404 拒绝（W4 差异模块补审计事件）", async () => {
    await expect(
      runWithContext(ctx(TENANT_A), () => assertOwned(loader, ITEM_B)),
    ).rejects.toMatchObject({ httpStatus: 404 });
  });

  it("T-14 并发请求上下文不串号", async () => {
    const tasks = Array.from({ length: 20 }, (_, i) => {
      const tid = i % 2 === 0 ? TENANT_A : TENANT_B;
      return runWithContext(ctx(tid), async () => {
        await Promise.resolve();
        return assertOwned(loader, ITEM_B).then((r) => r.tenantId).catch(() => "DENIED");
      });
    });
    const results = await Promise.all(tasks);
    expect(results.filter((r) => r === "DENIED")).toHaveLength(10);
    expect(results.filter((r) => r === TENANT_B)).toHaveLength(10);
  });
});
