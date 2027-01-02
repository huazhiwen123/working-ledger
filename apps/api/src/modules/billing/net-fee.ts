// apps/api/src/modules/billing/net-fee.ts —— 净额台账纯函数（P5，W7 D5 默认草案）
// 允许矩阵：四类科目 × 两类付款方；金额全程 Money / BigInt 整数分，禁止浮点。
// 合规红线：PAYROLL 及任何非白名单科目一律拒绝（DB 枚举 + assert_net_service_fee() 触发器双拦，
// 本函数是应用层第一道）；SAAS_SUBSCRIPTION 仅支付回调入账，手工登记走 assertManualNetItem 拒绝。
import { AppError, BillingCategory, Money, PayerType } from "@wl/shared";

export const NET_CATEGORIES = [
  BillingCategory.SAAS_SUBSCRIPTION,
  BillingCategory.RPO_SERVICE_FEE,
  BillingCategory.TXN_DATA_FEE,
  BillingCategory.PERSONAL_TOOL_FEE,
] as const;
export type NetCategory = (typeof NET_CATEGORIES)[number];

export const PAYER_TYPES = [PayerType.FACTORY, PayerType.INDIVIDUAL] as const;
export type NetPayerType = (typeof PAYER_TYPES)[number];

/** 允许矩阵（应用层默认，见设计方案 §4.5）：SAAS/RPO/TXN 仅 FACTORY；PERSONAL_TOOL_FEE 两者；其余组合拒绝。 */
const ALLOWED_PAIRS: Readonly<Record<NetCategory, readonly NetPayerType[]>> = {
  [BillingCategory.SAAS_SUBSCRIPTION]: [PayerType.FACTORY],
  [BillingCategory.RPO_SERVICE_FEE]: [PayerType.FACTORY],
  [BillingCategory.TXN_DATA_FEE]: [PayerType.FACTORY],
  [BillingCategory.PERSONAL_TOOL_FEE]: [PayerType.FACTORY, PayerType.INDIVIDUAL],
};

export function isAllowedPair(category: string, payerType: string): boolean {
  const allowed = (ALLOWED_PAIRS as Readonly<Record<string, readonly NetPayerType[] | undefined>>)[category];
  return allowed?.includes(payerType as NetPayerType) ?? false;
}

/** 净额台账条目入参（repository 写入前的最小校验面）。 */
export interface NetItemInput {
  category: string;
  payerType: string;
  amountCents: bigint;
}

function amountInvalid(): never {
  throw new AppError("VALIDATION_FAILED", 422, { reason: "AMOUNT_INVALID" });
}

/** 矩阵不符 → 422 VALIDATION_FAILED + detail.reason=CATEGORY_PAYER_MISMATCH。 */
function pairMismatch(category: string, payerType: string): never {
  throw new AppError("VALIDATION_FAILED", 422, { reason: "CATEGORY_PAYER_MISMATCH", category, payerType });
}

/** 统一校验：科目白名单（含 PAYROLL 拒绝）→ 付款方合法性 → 金额正整数 BigInt 分 → 科目-付款方矩阵。 */
export function assertNetItem(item: NetItemInput): void {
  if (!(NET_CATEGORIES as readonly string[]).includes(item.category)) {
    throw new AppError("NON_NET_ITEM_FORBIDDEN", 422);
  }
  if (!(PAYER_TYPES as readonly string[]).includes(item.payerType)) {
    throw new AppError("PAYER_TYPE_FORBIDDEN", 422);
  }
  if (typeof item.amountCents !== "bigint" || item.amountCents <= 0n) {
    amountInvalid();
  }
  if (!isAllowedPair(item.category, item.payerType)) {
    pairMismatch(item.category, item.payerType);
  }
}

/** 手工登记（POST /v1/billing/ledger）入口：SAAS_SUBSCRIPTION 仅支付回调入账，先拒再走统一校验。 */
export function assertManualNetItem(item: NetItemInput): void {
  if (item.category === BillingCategory.SAAS_SUBSCRIPTION) {
    throw new AppError("VALIDATION_FAILED", 422, { reason: "SAAS_SUBSCRIPTION_RESERVED" });
  }
  assertNetItem(item);
}

/** 预收应付额（W7 D4）：amountCents × prepayRatioBp / 10000，向上取整（「不低于」语义，奇数分进位）。
 *  比例范围（5000—10000）由 DTO/服务层校验；金额/比率负值由 Money.mulRateCeil 明确拒绝。 */
export function prepayDueCents(amountCents: bigint, prepayRatioBp: bigint): bigint {
  return Money.fromCents(amountCents).mulRateCeil(prepayRatioBp, 10000n).cents;
}
