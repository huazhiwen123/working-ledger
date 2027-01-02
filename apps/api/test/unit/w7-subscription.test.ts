// apps/api/test/unit/w7-subscription.test.ts —— 订阅价目 / 状态机 / 创建 / 取消 / 下单 / 列表 / 权限（W7 D1—D4、D9）
import { describe, expect, it } from "vitest";
import { AppError, PermCode, ROLE_PERMS, RoleCode, assertSubscriptionTransition, canSubscriptionTransition, SubscriptionStatus } from "@wl/shared";
import { assertPerm } from "../../src/common/rbac.guard.js";
import { caught, runAs } from "./w5-respond-fixtures.js";
import { NOW, SUBSCRIPTION_ID, TENANT_ID, USER_ID, makeBillingService, subRecord } from "./w7-billing-fixtures.js";
import { findPlan } from "../../src/modules/billing/plans.js";
import { prepayDueCents } from "../../src/modules/billing/net-fee.js";

function catchApp(run: () => void): { code?: string; httpStatus?: number; detail?: Record<string, unknown> } {
  try {
    run();
  } catch (e) {
    if (e instanceof AppError) return { code: e.code, httpStatus: e.httpStatus, detail: e.detail };
    throw e;
  }
  throw new Error("expected AppError but nothing thrown");
}

const PAY_ORDER_CHANNEL_PARAMS = {
  appId: "fake-appid",
  timeStamp: "1700000000",
  nonceStr: "fakenonce",
  package: "prepay_id=fake-prepay-id",
  signType: "RSA",
  paySign: "fake-sign",
};

const PENDING = SubscriptionStatus.PENDING;
const PAID = SubscriptionStatus.PAID;
const CANCELLED = SubscriptionStatus.CANCELLED;

describe("W7 三档价目（D1 草案）", () => {
  it("listPlans：BASIC / STANDARD / PRO 草案价 999 / 1,999 / 2,999 元", () => {
    const { service } = makeBillingService();
    expect(service.listPlans()).toEqual([
      { planCode: "BASIC", name: "基础版", monthlyAmountCents: 99900 },
      { planCode: "STANDARD", name: "标准版", monthlyAmountCents: 199900 },
      { planCode: "PRO", name: "专业版", monthlyAmountCents: 299900 },
    ]);
  });

  it("findPlan：白名单命中与未知拒绝；价目快照预收计算", () => {
    expect(findPlan("STANDARD")?.monthlyAmountCents).toBe(199900n);
    expect(findPlan("PAYROLL")).toBeUndefined();
    expect(prepayDueCents(199900n, 5000n)).toBe(99950n);
    expect(prepayDueCents(199900n, 7500n)).toBe(149925n);
    expect(prepayDueCents(199900n, 10000n)).toBe(199900n);
  });
});

describe("W7 订阅状态机（D3）", () => {
  it("合法跃迁仅 2 条：PENDING→PAID、PENDING→CANCELLED", () => {
    expect(canSubscriptionTransition(PENDING, PAID)).toBe(true);
    expect(canSubscriptionTransition(PENDING, CANCELLED)).toBe(true);
    expect(canSubscriptionTransition(PENDING, PENDING)).toBe(false);
    expect(canSubscriptionTransition(PAID, PENDING)).toBe(false);
    expect(canSubscriptionTransition(PAID, CANCELLED)).toBe(false);
    expect(canSubscriptionTransition(PAID, PAID)).toBe(false);
    expect(canSubscriptionTransition(CANCELLED, PENDING)).toBe(false);
    expect(canSubscriptionTransition(CANCELLED, PAID)).toBe(false);
    expect(canSubscriptionTransition(CANCELLED, CANCELLED)).toBe(false);
  });

  it("assertSubscriptionTransition：非法跃迁统一 409 STATE_TRANSITION_ILLEGAL + from/to", () => {
    const pairs: Array<[typeof PENDING, typeof PENDING]> = [
      [PENDING, PENDING], [PAID, PENDING], [PAID, PAID], [PAID, CANCELLED],
      [CANCELLED, PENDING], [CANCELLED, PAID], [CANCELLED, CANCELLED],
    ];
    for (const [from, to] of pairs) {
      const err = catchApp(() => { assertSubscriptionTransition(from, to); });
      expect(err.code, `${from}->${to}`).toBe("STATE_TRANSITION_ILLEGAL");
      expect(err.httpStatus).toBe(409);
      expect(err.detail).toEqual({ from, to });
    }
  });
});

describe("W7 创建订阅单：入参与视图（D1/D2/D4）", () => {
  it("默认账期 = 当月、默认预收 5000bp：价目快照与入参正确", async () => {
    const { service, repo } = makeBillingService();
    await runAs(() => service.createSubscription({ planCode: "STANDARD" }, NOW));
    expect(repo.insertInputs).toEqual([{
      tenantId: TENANT_ID,
      planCode: "STANDARD",
      period: "2027-01",
      amountCents: 199900n,
      prepayRatioBp: 5000,
    }]);
  });

  it("创建视图：PENDING 起步、预收 99950、尾款全额、active=false", async () => {
    const { service } = makeBillingService();
    const view = await runAs(() => service.createSubscription({ planCode: "STANDARD" }, NOW));
    expect(view).toEqual({
      subscriptionId: SUBSCRIPTION_ID,
      planCode: "STANDARD",
      period: "2027-01",
      status: "PENDING",
      amountCents: 199900,
      prepayRatioBp: 5000,
      prepayDueCents: 99950,
      paidCents: 0,
      outstandingCents: 199900,
      paidAt: null,
      expiresAt: null,
      active: false,
    });
  });

  it("显式账期/预收比例生效：7500bp 预收向上取整；次月可建", async () => {
    const { service, repo } = makeBillingService();
    await runAs(() => service.createSubscription({ planCode: "BASIC", period: "2027-02", prepayRatioBp: 7500 }, NOW));
    expect(repo.insertInputs[0]).toMatchObject({ planCode: "BASIC", period: "2027-02", prepayRatioBp: 7500, amountCents: 99900n });
  });

});

describe("W7 创建订阅单：校验拒绝（D1/D2/D4）", () => {
  it("非法 planCode / period 窗口外 / 预收比例越界：受控 422，不触达仓库", async () => {
    const { service, repo } = makeBillingService();
    for (const [input, reason] of [
      [{}, "PLAN_CODE_INVALID"],
      [{ planCode: "PAYROLL" }, "PLAN_CODE_INVALID"],
      [{ planCode: "BASIC", period: "2026-12" }, "PERIOD_INVALID"],
      [{ planCode: "BASIC", period: "2027-03" }, "PERIOD_INVALID"],
      [{ planCode: "BASIC", period: "2027-1" }, "PERIOD_INVALID"],
      [{ planCode: "BASIC", prepayRatioBp: 4999 }, "PREPAY_RATIO_INVALID"],
      [{ planCode: "BASIC", prepayRatioBp: 10001 }, "PREPAY_RATIO_INVALID"],
      [{ planCode: "BASIC", prepayRatioBp: 5000.5 }, "PREPAY_RATIO_INVALID"],
    ] as Array<[Record<string, unknown>, string]>) {
      const err = await caught(runAs(() => service.createSubscription(input, NOW)));
      expect(err, reason).toMatchObject({ code: "VALIDATION_FAILED", httpStatus: 422, detail: { reason } });
    }
    expect(repo.insertInputs).toHaveLength(0);
  });

  it("同租户同账期重复建单：422 SUBSCRIPTION_EXISTS", async () => {
    const { service, repo } = makeBillingService();
    repo.insertResult = null;
    const err = await caught(runAs(() => service.createSubscription({ planCode: "BASIC" }, NOW)));
    expect(err).toMatchObject({ code: "VALIDATION_FAILED", httpStatus: 422, detail: { reason: "SUBSCRIPTION_EXISTS" } });
    expect(repo.insertInputs).toHaveLength(1);
  });
});

describe("W7 撤单（D3）", () => {
  it("PENDING 可撤：条件更新落库，返回 CANCELLED", async () => {
    const { service, repo } = makeBillingService();
    const res = await runAs(() => service.cancelSubscription(SUBSCRIPTION_ID));
    expect(res).toEqual({ subscriptionId: SUBSCRIPTION_ID, status: "CANCELLED" });
    expect(repo.cancelCalls).toEqual([SUBSCRIPTION_ID]);
  });

  it("PAID / CANCELLED 再撤：409 SUBSCRIPTION_TRANSITION_ILLEGAL + from/to，不执行条件更新", async () => {
    for (const status of ["PAID", "CANCELLED"] as const) {
      const { service, repo } = makeBillingService();
      repo.found = subRecord({ status, paidAt: status === "PAID" ? NOW : null });
      const err = await caught(runAs(() => service.cancelSubscription(SUBSCRIPTION_ID)));
      expect(err, status).toMatchObject({
        code: "STATE_TRANSITION_ILLEGAL",
        httpStatus: 409,
        detail: { reason: "SUBSCRIPTION_TRANSITION_ILLEGAL", from: status, to: "CANCELLED" },
      });
      expect(repo.cancelCalls).toHaveLength(0);
    }
  });

  it("他租 / 不存在：404 RESOURCE_NOT_FOUND + CROSS_TENANT_WRITE 审计（resourceType=subscription）", async () => {
    const { service, repo, security } = makeBillingService();
    repo.found = null;
    const err = await caught(runAs(() => service.cancelSubscription(SUBSCRIPTION_ID)));
    expect(err).toMatchObject({ code: "RESOURCE_NOT_FOUND", httpStatus: 404 });
    expect(repo.cancelCalls).toHaveLength(0);
    expect(security.events).toEqual([{
      action: "CROSS_TENANT_WRITE",
      resourceType: "subscription",
      resourceId: SUBSCRIPTION_ID,
      payload: { subscriptionId: SUBSCRIPTION_ID, actor: USER_ID },
    }]);
  });

  it("并发竞态：条件更新 0 行 → 重读后按最新状态 409，不抛 500", async () => {
    const { service, repo } = makeBillingService();
    repo.cancelOk = false;
    repo.found = subRecord({ status: "PAID", paidAt: NOW }); // 竞态期间回调已置 PAID
    const err = await caught(runAs(() => service.cancelSubscription(SUBSCRIPTION_ID)));
    expect(err).toMatchObject({
      code: "STATE_TRANSITION_ILLEGAL",
      httpStatus: 409,
      detail: { reason: "SUBSCRIPTION_TRANSITION_ILLEGAL", from: "PAID", to: "CANCELLED" },
    });
  });
});

describe("W7 创建支付单（D3/D4）", () => {
  it("PENDING 下单：金额 = 预收额，orderId = subscriptionId，subject 含套餐与账期", async () => {
    const { service, pay } = makeBillingService();
    const res = await runAs(() => service.createPayOrder(SUBSCRIPTION_ID));
    expect(pay.createOrderInputs).toEqual([{
      orderId: SUBSCRIPTION_ID,
      amountCents: 99950n,
      subject: "真工明账 标准版 2027-01 账期订阅",
    }]);
    expect(res).toEqual({
      subscriptionId: SUBSCRIPTION_ID,
      orderId: SUBSCRIPTION_ID,
      amountCents: 99950,
      prepayId: "fake-prepay-id",
      channelParams: PAY_ORDER_CHANNEL_PARAMS,
    });
    expect(res.channelParams).toMatchObject({ appId: "fake-appid" });
  });

  it("非 PENDING 下单 409；他租/不存在 404 + 审计", async () => {
    const { service, repo, pay, security } = makeBillingService();
    repo.found = subRecord({ status: "CANCELLED" });
    const err = await caught(runAs(() => service.createPayOrder(SUBSCRIPTION_ID)));
    expect(err).toMatchObject({
      code: "STATE_TRANSITION_ILLEGAL",
      httpStatus: 409,
      detail: { reason: "SUBSCRIPTION_TRANSITION_ILLEGAL", from: "CANCELLED", to: "PAID" },
    });
    repo.found = null;
    const err2 = await caught(runAs(() => service.createPayOrder(SUBSCRIPTION_ID)));
    expect(err2).toMatchObject({ code: "RESOURCE_NOT_FOUND", httpStatus: 404 });
    expect(pay.createOrderInputs).toHaveLength(0);
    expect(security.events).toHaveLength(1);
  });
});

describe("W7 订阅列表（D3）", () => {
  it("分页 + 过滤入参透传；paidCents / outstandingCents / active 派生正确", async () => {
    const { service, repo } = makeBillingService();
    const expires = new Date("2027-01-31T16:00:00.000Z");
    repo.listResult = {
      total: 2,
      items: [
        subRecord({ status: "PENDING" }),
        subRecord({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2", status: "PAID", paidAt: NOW, expiresAt: expires }),
      ],
    };
    repo.paidMap.set(SUBSCRIPTION_ID, 99950n);
    const res = await runAs(() => service.listSubscriptions({ page: 2, pageSize: 20, period: "2027-01", status: undefined }));
    expect(repo.listInputs).toEqual([{ tenantId: TENANT_ID, page: 2, pageSize: 20, period: "2027-01", status: undefined }]);
    expect(res.total).toBe(2);
    expect(res.items[0]).toMatchObject({ status: "PENDING", paidCents: 99950, outstandingCents: 99950, active: false });
    expect(res.items[1]).toMatchObject({ status: "PAID", paidCents: 0, outstandingCents: 199900, active: true, expiresAt: expires.toISOString() });
  });

  it("过期 PAID：active=false（按 expires_at 派生，不落状态）", async () => {
    const { service, repo } = makeBillingService();
    repo.listResult = {
      total: 1,
      items: [subRecord({ status: "PAID", paidAt: NOW, expiresAt: new Date("2026-12-31T16:00:00.000Z") })],
    };
    const res = await runAs(() => service.listSubscriptions({ page: 1, pageSize: 50 }));
    expect(res.items[0]?.active).toBe(false);
  });
});

describe("W7 权限矩阵（D9：不新增权限码）", () => {
  it("billing.write 仅 factory_admin；billing.read = factory_admin / operator", () => {
    expect(() => { assertPerm([PermCode.BILLING_WRITE], ROLE_PERMS[RoleCode.FACTORY_ADMIN] ?? []); }).not.toThrow();
    expect(() => { assertPerm([PermCode.BILLING_WRITE], ROLE_PERMS[RoleCode.OPERATOR] ?? []); }).toThrow(AppError);
    expect(() => { assertPerm([PermCode.BILLING_READ], ROLE_PERMS[RoleCode.OPERATOR] ?? []); }).not.toThrow();
    for (const role of [RoleCode.SUPPLIER, RoleCode.INDIVIDUAL, RoleCode.PLATFORM_ADMIN]) {
      expect(() => { assertPerm([PermCode.BILLING_READ], ROLE_PERMS[role] ?? []); }, role).toThrow(AppError);
      expect(() => { assertPerm([PermCode.BILLING_WRITE], ROLE_PERMS[role] ?? []); }, role).toThrow(AppError);
    }
  });
});
