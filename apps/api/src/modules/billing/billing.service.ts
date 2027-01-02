// apps/api/src/modules/billing/billing.service.ts —— 跨模块唯一入口（AGENTS 0-6：只暴露 service 方法）
// 订阅创建/列表/取消/下单、发票信息 upsert 与脱敏；金额全程 Money/BigInt 分，出参 number。
// 状态机：共享 SUBSCRIPTION_FLOW 兜底，服务层封装 detail.reason=SUBSCRIPTION_TRANSITION_ILLEGAL（§4.9）。
import { Inject, Injectable } from "@nestjs/common";
import { AppError, canSubscriptionTransition, type SubscriptionState } from "@wl/shared";
import { assertNoPii } from "../../common/audit.interceptor.js";
import { PrismaService } from "../../common/prisma.service.js";
import { SecurityEventService } from "../../common/security-event.js";
import { currentContext } from "../../common/tenant-context.js";
import { WECHAT_PORT, type WechatPort } from "../../adapters/pay/pay.port.js";
import { normalizeEmail, isValidEmail, isValidTaxNo, normalizeTaxNo } from "./billing-invoice.js";
import { currentPeriod, isPeriodAllowed, nextPeriod, periodEndExclusive } from "./billing-period.js";
import { toInvoiceProfileView, toSubscriptionListItem, toSubscriptionView, type InvoiceProfileView, type SubscriptionRecord, type SubscriptionView } from "./billing-records.js";
import type { CancelSubscriptionResult, InvoiceProfilePutDto, PayOrderResult, SubscriptionListResult } from "./dto/billing.dto.js";
import { BillingRepository } from "./billing.repository.js";
import { findPlan, toPlanViews, type PlanView } from "./plans.js";
import { prepayDueCents } from "./net-fee.js";

const DEFAULT_PREPAY_RATIO_BP = 5000;
const PREPAY_RATIO_MIN_BP = 5000;
const PREPAY_RATIO_MAX_BP = 10000;

function validation(reason: string, extra: Record<string, unknown> = {}): AppError {
  return new AppError("VALIDATION_FAILED", 422, { reason, ...extra });
}

function transitionIllegal(from: SubscriptionState, to: SubscriptionState): AppError {
  return new AppError("STATE_TRANSITION_ILLEGAL", 409, {
    reason: "SUBSCRIPTION_TRANSITION_ILLEGAL",
    from,
    to,
  });
}

export interface CreateSubscriptionInput {
  readonly planCode?: string | undefined;
  readonly period?: string | undefined;
  readonly prepayRatioBp?: number | undefined;
}

@Injectable()
export class BillingService {
  constructor(
    @Inject(BillingRepository) private readonly repo: BillingRepository,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(SecurityEventService) private readonly security: SecurityEventService,
    @Inject(WECHAT_PORT) private readonly wechat: WechatPort,
  ) {}

  // ── 价目 ────────────────────────────────────────────────────────────
  listPlans(): PlanView[] {
    return toPlanViews();
  }

  // ── 订阅 ────────────────────────────────────────────────────────────
  /** 创建订阅单（PENDING 起步）：planCode 白名单、period ∈ {当月, 次月}（+08:00）、预收 5000—10000bp；
   *  amount_cents 取建单时价目快照；同租户同账期 422 SUBSCRIPTION_EXISTS。 */
  async createSubscription(input: CreateSubscriptionInput, now: Date = new Date()): Promise<SubscriptionView> {
    const plan = findPlan(input.planCode ?? "");
    if (plan === undefined) throw validation("PLAN_CODE_INVALID");

    const period = input.period ?? currentPeriod(now);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period) || !isPeriodAllowed(period, now)) {
      throw validation("PERIOD_INVALID", { allowed: [currentPeriod(now), nextPeriod(now)] });
    }

    const prepayRatioBp = input.prepayRatioBp ?? DEFAULT_PREPAY_RATIO_BP;
    if (!Number.isInteger(prepayRatioBp) || prepayRatioBp < PREPAY_RATIO_MIN_BP || prepayRatioBp > PREPAY_RATIO_MAX_BP) {
      throw validation("PREPAY_RATIO_INVALID");
    }

    const { tenantId } = currentContext();
    const record = await this.prisma.withTenant(async (tx) =>
      this.repo.insertSubscription(tx, {
        tenantId,
        planCode: plan.planCode,
        period,
        amountCents: plan.monthlyAmountCents,
        prepayRatioBp,
      }),
    );
    if (record === null) throw validation("SUBSCRIPTION_EXISTS");
    return this.toViewWithPaid(record, now);
  }

  /** 列表：分页 + period/status 过滤；每项含预收/已收/尾款与派生 active。 */
  async listSubscriptions(query: { period?: string | undefined; status?: SubscriptionState | undefined; page: number; pageSize: number }): Promise<SubscriptionListResult> {
    const { tenantId } = currentContext();
    const { total, items } = await this.repo.listSubscriptions({ ...query, tenantId });
    const paidMap = await this.repo.paidCentsByOrder(tenantId, items.map((r) => r.id));
    const now = new Date();
    return {
      total,
      page: query.page,
      pageSize: query.pageSize,
      items: items.map((r) => toSubscriptionListItem(r, paidMap.get(r.id) ?? 0n, now)),
    };
  }

  /** 撤单：仅 PENDING 可撤；PAID/CANCELLED 再撤 409；他租/不存在 404 + CROSS_TENANT_WRITE。 */
  async cancelSubscription(subscriptionId: string): Promise<CancelSubscriptionResult> {
    const { tenantId, userId } = currentContext();
    const record = await this.repo.findSubscription(tenantId, subscriptionId);
    if (record === null) {
      await this.recordCrossTenantWrite(subscriptionId, userId);
      throw new AppError("RESOURCE_NOT_FOUND", 404);
    }
    this.assertTransition(record.status, "CANCELLED");

    const cancelled = await this.repo.cancelIfPending(tenantId, subscriptionId);
    if (!cancelled) {
      // 并发竞态（回调已置 PAID / 已撤单）：重读后按当前状态判 409，不抛 500
      const latest = await this.repo.findSubscription(tenantId, subscriptionId);
      throw transitionIllegal(latest?.status ?? record.status, "CANCELLED");
    }
    return { subscriptionId, status: "CANCELLED" };
  }

  /** 创建支付单：仅 PENDING；单笔金额固定为预收额；调 WECHAT_PORT.createOrder，不落支付单表。 */
  async createPayOrder(subscriptionId: string): Promise<PayOrderResult> {
    const { tenantId, userId } = currentContext();
    const record = await this.repo.findSubscription(tenantId, subscriptionId);
    if (record === null) {
      await this.recordCrossTenantWrite(subscriptionId, userId);
      throw new AppError("RESOURCE_NOT_FOUND", 404);
    }
    this.assertTransition(record.status, "PAID");

    const plan = findPlan(record.planCode);
    const subject = `真工明账 ${plan?.name ?? record.planCode} ${record.period} 账期订阅`;
    const amountCents = prepayDueCents(record.amountCents, BigInt(record.prepayRatioBp));
    const order = await this.wechat.createOrder({ orderId: record.id, amountCents, subject });
    return {
      subscriptionId: record.id,
      orderId: record.id,
      amountCents: Number(amountCents),
      prepayId: order.prepayId,
      channelParams: order.channelParams,
    };
  }

  // ── 发票信息 ────────────────────────────────────────────────────────
  /** GET：未登记返回 null；出参一律脱敏（taxNo/email 不返回原文）。 */
  async getInvoiceProfile(): Promise<InvoiceProfileView | null> {
    const { tenantId } = currentContext();
    const record = await this.repo.findInvoiceProfile(tenantId);
    return record === null ? null : toInvoiceProfileView(record);
  }

  /** PUT：upsert；taxNo/email/title 格式受控 422；PII 原文（title/email）400；出参脱敏。
   *  taxNo 为合法业务字段（18 位统一社会信用代码会命中证件 PII 正则），不进 assertNoPii 扫描面，
   *  合法性由 isValidTaxNo 严格校验（格式 + GB 32100 校验码）；HTTP 审计面豁免见 audit.interceptor.ts #12。 */
  async putInvoiceProfile(input: InvoiceProfilePutDto): Promise<InvoiceProfileView> {
    const title = (input.title ?? "").trim();
    const taxNo = normalizeTaxNo(input.taxNo ?? "");
    const email = normalizeEmail(input.email ?? "");
    assertNoPii({ title, email });

    if (title.length < 1 || title.length > 120) throw validation("TITLE_INVALID");
    if (!isValidTaxNo(taxNo)) throw validation("TAX_NO_INVALID");
    if (!isValidEmail(email)) throw validation("EMAIL_INVALID");

    const { tenantId, userId } = currentContext();
    const record = await this.repo.upsertInvoiceProfile(tenantId, { title, taxNo, email, updatedBy: userId });
    return toInvoiceProfileView(record);
  }

  // ── 内部 ────────────────────────────────────────────────────────────
  private assertTransition(from: SubscriptionState, to: SubscriptionState): void {
    if (!canSubscriptionTransition(from, to)) throw transitionIllegal(from, to);
  }

  private toViewWithPaid(record: SubscriptionRecord, now: Date): SubscriptionView {
    return toSubscriptionView(record, 0n, now);
  }

  private async recordCrossTenantWrite(subscriptionId: string, userId: string): Promise<void> {
    await this.security.record({
      action: "CROSS_TENANT_WRITE",
      resourceType: "subscription",
      resourceId: subscriptionId,
      payload: { subscriptionId, actor: userId },
    });
  }
}

/** 供回调（步骤 5）与账单（步骤 4）复用的派生口径：预收额与到期边界。 */
export function subscriptionDerivations(record: Pick<SubscriptionRecord, "amountCents" | "prepayRatioBp" | "period">): { prepayDue: bigint; expiresAt: Date | null } {
  return {
    prepayDue: prepayDueCents(record.amountCents, BigInt(record.prepayRatioBp)),
    expiresAt: periodEndExclusive(record.period),
  };
}
