// apps/api/src/modules/billing/billing-records.ts —— 订阅/发票记录类型与视图映射（不暴露内部列名）
// 金额以整数分（number）出参，与 W4/W5/W6 视图层口径一致；active 由 status + expires_at 派生，不落库。
import { SubscriptionStatus, type SubscriptionState } from "@wl/shared";
import { maskEmail, maskTaxNo } from "./billing-invoice.js";
import { prepayDueCents } from "./net-fee.js";

export interface SubscriptionRecord {
  id: string;
  tenantId: string;
  planCode: string;
  period: string;
  amountCents: bigint;
  prepayRatioBp: number;
  status: SubscriptionState;
  paidAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}

export interface SubscriptionView {
  subscriptionId: string;
  planCode: string;
  period: string;
  status: SubscriptionState;
  /** 账期全额（建单时价目快照） */
  amountCents: number;
  prepayRatioBp: number;
  /** 预收应付额 = amount × prepayRatioBp / 10000 向上取整 */
  prepayDueCents: number;
  /** 该订阅单已入账合计（billing_ledger 中 order_id 指向本单的 SAAS_SUBSCRIPTION 合计） */
  paidCents: number;
  /** 尾款 = amount − paid（不为负；W7 不建应收、不追缴） */
  outstandingCents: number;
  paidAt: string | null;
  expiresAt: string | null;
  /** 派生：status=PAID 且 expires_at 未过 */
  active: boolean;
}

export function toSubscriptionView(
  record: SubscriptionRecord,
  paidCents: bigint,
  now: Date,
): SubscriptionView {
  const prepayDue = prepayDueCents(record.amountCents, BigInt(record.prepayRatioBp));
  const amount = record.amountCents;
  const outstanding = paidCents >= amount ? 0n : amount - paidCents;
  const expires = record.expiresAt;
  return {
    subscriptionId: record.id,
    planCode: record.planCode,
    period: record.period,
    status: record.status,
    amountCents: Number(amount),
    prepayRatioBp: record.prepayRatioBp,
    prepayDueCents: Number(prepayDue),
    paidCents: Number(paidCents),
    outstandingCents: Number(outstanding),
    paidAt: record.paidAt?.toISOString() ?? null,
    expiresAt: expires?.toISOString() ?? null,
    active: record.status === SubscriptionStatus.PAID && expires !== null && expires.getTime() > now.getTime(),
  };
}

export function toSubscriptionListItem(
  record: SubscriptionRecord,
  paidCents: bigint,
  now: Date,
): SubscriptionView {
  return toSubscriptionView(record, paidCents, now);
}

export interface InvoiceProfileRecord {
  title: string;
  taxNo: string;
  email: string;
  updatedAt: Date | null;
}

/** GET/PUT /v1/billing/invoice-profile 出参：绝不返回 taxNo/email 原文。 */
export interface InvoiceProfileView {
  title: string;
  taxNoMasked: string;
  emailMasked: string;
  updatedAt: string | null;
}

export function toInvoiceProfileView(record: InvoiceProfileRecord): InvoiceProfileView {
  return {
    title: record.title,
    taxNoMasked: maskTaxNo(record.taxNo),
    emailMasked: maskEmail(record.email),
    updatedAt: record.updatedAt?.toISOString() ?? null,
  };
}
