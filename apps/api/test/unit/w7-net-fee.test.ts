// apps/api/test/unit/w7-net-fee.test.ts —— 净额台账纯函数（P5，W7 D5）：矩阵 / PAYROLL / 负值 / 预收取整 / 受控错误
import { describe, expect, it } from "vitest";
import { AppError, BillingCategory, PayerType } from "@wl/shared";
import {
  assertManualNetItem,
  assertNetItem,
  isAllowedPair,
  NET_CATEGORIES,
  PAYER_TYPES,
  prepayDueCents,
} from "../../src/modules/billing/net-fee.js";

const { SAAS_SUBSCRIPTION, RPO_SERVICE_FEE, TXN_DATA_FEE, PERSONAL_TOOL_FEE } = BillingCategory;
const { FACTORY, INDIVIDUAL } = PayerType;

function catchAppError(run: () => void): AppError {
  try {
    run();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("expected AppError but nothing thrown");
}

describe("W7 净额允许矩阵", () => {
  it("isAllowedPair 全表：SAAS/RPO/TXN 仅 FACTORY，PERSONAL_TOOL_FEE 两者", () => {
    const expectMatrix: Array<[string, string, boolean]> = [
      [SAAS_SUBSCRIPTION, FACTORY, true],
      [SAAS_SUBSCRIPTION, INDIVIDUAL, false],
      [RPO_SERVICE_FEE, FACTORY, true],
      [RPO_SERVICE_FEE, INDIVIDUAL, false],
      [TXN_DATA_FEE, FACTORY, true],
      [TXN_DATA_FEE, INDIVIDUAL, false],
      [PERSONAL_TOOL_FEE, FACTORY, true],
      [PERSONAL_TOOL_FEE, INDIVIDUAL, true],
    ];
    for (const [category, payer, allowed] of expectMatrix) {
      expect(isAllowedPair(category, payer), `${category}×${payer}`).toBe(allowed);
    }
    // 未知科目/付款方一律 false，不抛
    expect(isAllowedPair("PAYROLL", FACTORY)).toBe(false);
    expect(isAllowedPair(SAAS_SUBSCRIPTION, "GOVERNMENT")).toBe(false);
  });

  it("NET_CATEGORIES / PAYER_TYPES 白名单恰好四类两类", () => {
    expect([...NET_CATEGORIES]).toEqual([SAAS_SUBSCRIPTION, RPO_SERVICE_FEE, TXN_DATA_FEE, PERSONAL_TOOL_FEE]);
    expect([...PAYER_TYPES]).toEqual([FACTORY, INDIVIDUAL]);
  });
});

describe("W7 assertNetItem 合法项", () => {
  it("五个允许组合全部通过（4 科目矩阵，SAAS 仅回调场景以合法组合验证）", () => {
    const legal: Array<[string, string]> = [
      [SAAS_SUBSCRIPTION, FACTORY],
      [RPO_SERVICE_FEE, FACTORY],
      [TXN_DATA_FEE, FACTORY],
      [PERSONAL_TOOL_FEE, FACTORY],
      [PERSONAL_TOOL_FEE, INDIVIDUAL],
    ];
    for (const [category, payerType] of legal) {
      expect(() => { assertNetItem({ category, payerType, amountCents: 1n }); }, `${category}×${payerType}`).not.toThrow();
    }
  });
});

describe("W7 assertNetItem 非法项与受控错误", () => {
  it("非白名单科目（含 PAYROLL）→ 422 NON_NET_ITEM_FORBIDDEN，无 reason", () => {
    for (const category of ["PAYROLL", "TAX_FEE", "", "saas_subscription"]) {
      const e = catchAppError(() => { assertNetItem({ category, payerType: FACTORY, amountCents: 100n }); });
      expect(e.code).toBe("NON_NET_ITEM_FORBIDDEN");
      expect(e.httpStatus).toBe(422);
      expect(e.detail).toBeUndefined();
    }
  });

  it("付款方不在白名单 → 422 PAYER_TYPE_FORBIDDEN，无 reason", () => {
    for (const payerType of ["GOVERNMENT", "PLATFORM", "factory", ""]) {
      const e = catchAppError(() => { assertNetItem({ category: RPO_SERVICE_FEE, payerType, amountCents: 100n }); });
      expect(e.code).toBe("PAYER_TYPE_FORBIDDEN");
      expect(e.detail).toBeUndefined();
    }
  });

  it("金额 0 / 负 / 非 BigInt → 422 VALIDATION_FAILED + reason=AMOUNT_INVALID", () => {
    for (const amountCents of [0n, -1n, 100 as unknown as bigint]) {
      const e = catchAppError(() => { assertNetItem({ category: RPO_SERVICE_FEE, payerType: FACTORY, amountCents }); });
      expect(e.code).toBe("VALIDATION_FAILED");
      expect(e.detail).toEqual({ reason: "AMOUNT_INVALID" });
    }
  });

  it("合法科目 × 合法付款方但矩阵不符 → 422 + reason=CATEGORY_PAYER_MISMATCH", () => {
    for (const [category, payerType] of [
      [SAAS_SUBSCRIPTION, INDIVIDUAL],
      [RPO_SERVICE_FEE, INDIVIDUAL],
      [TXN_DATA_FEE, INDIVIDUAL],
    ] as Array<[string, string]>) {
      const e = catchAppError(() => { assertNetItem({ category, payerType, amountCents: 100n }); });
      expect(e.code).toBe("VALIDATION_FAILED");
      expect(e.httpStatus).toBe(422);
      expect(e.detail).toEqual({ reason: "CATEGORY_PAYER_MISMATCH", category, payerType });
    }
  });
});

describe("W7 assertManualNetItem 手工登记边界", () => {
  it("SAAS_SUBSCRIPTION 手工登记被拒 → 422 + reason=SAAS_SUBSCRIPTION_RESERVED", () => {
    const e = catchAppError(() => { assertManualNetItem({ category: SAAS_SUBSCRIPTION, payerType: FACTORY, amountCents: 99950n }); });
    expect(e.code).toBe("VALIDATION_FAILED");
    expect(e.httpStatus).toBe(422);
    expect(e.detail).toEqual({ reason: "SAAS_SUBSCRIPTION_RESERVED" });
  });

  it("其余三类手工登记走统一校验（合法通过 / 非法同样拒绝）", () => {
    expect(() => { assertManualNetItem({ category: PERSONAL_TOOL_FEE, payerType: INDIVIDUAL, amountCents: 5000n }); }).not.toThrow();
    const payroll = catchAppError(() => { assertManualNetItem({ category: "PAYROLL", payerType: FACTORY, amountCents: 1n }); });
    expect(payroll.code).toBe("NON_NET_ITEM_FORBIDDEN");
    const zero = catchAppError(() => { assertManualNetItem({ category: TXN_DATA_FEE, payerType: FACTORY, amountCents: 0n }); });
    expect(zero.detail).toEqual({ reason: "AMOUNT_INVALID" });
  });
});

describe("W7 prepayDueCents（封装 Money.mulRateCeil）", () => {
  it("三档草案价 × 50% 与奇数分向上取整", () => {
    expect(prepayDueCents(99900n, 5000n)).toBe(49950n);
    expect(prepayDueCents(199900n, 5000n)).toBe(99950n);
    expect(prepayDueCents(299900n, 5000n)).toBe(149950n);
    expect(prepayDueCents(101n, 5000n)).toBe(51n);
    expect(prepayDueCents(199900n, 10000n)).toBe(199900n);
  });

  it("非法入参沿用 Money 的明确拒绝；比例 0 为合法边界返回 0", () => {
    expect(() => { prepayDueCents(-1n, 5000n); }).toThrow("MONEY_MUL_RATE_CEIL_INVALID");
    expect(() => { prepayDueCents(100n, -1n); }).toThrow("MONEY_MUL_RATE_CEIL_INVALID");
    expect(prepayDueCents(100n, 0n)).toBe(0n);
  });
});
