// apps/api/src/modules/billing/dto/billing.dto.ts —— W7 订阅/发票契约（Zod，接口唯一事实源）
// 形状/类型由 DTO 拦（ZodError → 422 VALIDATION_FAILED）；业务 reason 由服务层给出（§4.9）。
import { z } from "zod";
import type { SubscriptionState } from "@wl/shared";
import type { InvoiceProfileView, SubscriptionView } from "../billing-records.js";

export const SubscriptionIdParamDto = z.object({ subscriptionId: z.uuid() });
export type SubscriptionIdParamDto = z.infer<typeof SubscriptionIdParamDto>;

const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const SUBSCRIPTION_STATUSES = ["PENDING", "PAID", "CANCELLED"] as const;

/** POST /v1/billing/subscriptions：period 缺省当月、prepayRatioBp 缺省 5000 由服务层落。 */
export const CreateSubscriptionDto = z.object({
  planCode: z.string().optional(),
  period: z.string().trim().regex(PERIOD_PATTERN, "账期格式须为 YYYY-MM").optional(),
  prepayRatioBp: z.coerce.number().int().optional(),
});
export type CreateSubscriptionDto = z.infer<typeof CreateSubscriptionDto>;

/** GET /v1/billing/subscriptions（query 一律字符串，分页数字用 coerce）。 */
export const SubscriptionListQueryDto = z.object({
  period: z.string().trim().regex(PERIOD_PATTERN, "账期格式须为 YYYY-MM").optional(),
  status: z.enum(SUBSCRIPTION_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type SubscriptionListQueryDto = z.infer<typeof SubscriptionListQueryDto>;

export interface SubscriptionListResult {
  total: number;
  page: number;
  pageSize: number;
  items: SubscriptionView[];
}

/** POST …/cancel */
export interface CancelSubscriptionResult {
  subscriptionId: string;
  status: "CANCELLED";
}

/** POST …/pay-order：金额固定为预收额；不落支付单表（幂等由回调 pay_event 保证）。 */
export interface PayOrderResult {
  subscriptionId: string;
  orderId: string;
  amountCents: number;
  prepayId: string;
  channelParams: Readonly<Record<string, string>>;
}

/** PUT /v1/billing/invoice-profile：严格对象，拒多余字段；格式 reason 由服务层给出。 */
export const InvoiceProfilePutDto = z
  .object({
    title: z.string().optional(),
    taxNo: z.string().optional(),
    email: z.string().optional(),
  })
  .strict();
export type InvoiceProfilePutDto = z.infer<typeof InvoiceProfilePutDto>;

/** GET/PUT /v1/billing/invoice-profile 出参：无记录返回 null（脱敏视图，不返回原文）。 */
export type InvoiceProfileResult = InvoiceProfileView | null;

export type SubscriptionViewResult = SubscriptionView;
export type SubscriptionStatusValue = SubscriptionState;
