// apps/api/src/modules/billing/billing.repository.ts —— 订阅与发票信息读写（仅本模块 import）
// 订阅建单用 ON CONFLICT (tenant_id, period) DO NOTHING RETURNING + 回读判冲突；
// 取消用条件更新（status='PENDING'）保证与回调并发安全；paidCents 由 billing_ledger 按 order_id 汇总。
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { Prisma, type subscription } from "@prisma/client";
import type { SubscriptionState } from "@wl/shared";
import { PrismaService } from "../../common/prisma.service.js";
import type { SubscriptionRecord } from "./billing-records.js";

export interface InsertSubscriptionInput {
  readonly tenantId: string;
  readonly planCode: string;
  readonly period: string;
  readonly amountCents: bigint;
  readonly prepayRatioBp: number;
}

export interface ListSubscriptionsInput {
  readonly tenantId: string;
  readonly period?: string | undefined;
  readonly status?: SubscriptionState | undefined;
  readonly page: number;
  readonly pageSize: number;
}

export interface InvoiceProfileWrite {
  readonly title: string;
  readonly taxNo: string;
  readonly email: string;
  readonly updatedBy: string;
}

function toRecord(row: subscription): SubscriptionRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    planCode: row.plan_code,
    period: row.period,
    amountCents: row.amount_cents,
    prepayRatioBp: row.prepay_ratio_bp,
    status: row.status,
    paidAt: row.paid_at,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

@Injectable()
export class BillingRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** 同事务建单（PENDING 起步）；(tenant_id, period) 冲突返回 null（调用方 422 SUBSCRIPTION_EXISTS）。 */
  async insertSubscription(tx: Prisma.TransactionClient, input: InsertSubscriptionInput): Promise<SubscriptionRecord | null> {
    const id = randomUUID();
    const inserted = await tx.$queryRaw<subscription[]>`
      INSERT INTO "subscription" ("id", "tenant_id", "plan_code", "period", "amount_cents", "prepay_ratio_bp", "status", "created_at")
      VALUES (${id}::uuid, ${input.tenantId}::uuid, ${input.planCode}, ${input.period}, ${input.amountCents}, ${input.prepayRatioBp}, 'PENDING'::"SubscriptionStatus", now())
      ON CONFLICT ("tenant_id", "period") DO NOTHING
      RETURNING *`;
    if (inserted.length > 0) {
      const row = inserted[0];
      return row === undefined ? null : toRecord(row);
    }
    const existing = await tx.subscription.findFirst({
      where: { tenant_id: input.tenantId, period: input.period },
    });
    return existing === null ? null : toRecord(existing);
  }

  /** 定位：tenant + id；不可见返回 null（调用方 404 + CROSS_TENANT_WRITE）。 */
  async findSubscription(tenantId: string, subscriptionId: string): Promise<SubscriptionRecord | null> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.subscription.findFirst({ where: { tenant_id: tenantId, id: subscriptionId } });
      return row === null ? null : toRecord(row);
    });
  }

  /** 已入账合计：billing_ledger 中 order_id 指向本租户这些订阅单的金额（SAAS_SUBSCRIPTION 仅回调入账）。 */
  async paidCentsByOrder(tenantId: string, subscriptionIds: string[]): Promise<Map<string, bigint>> {
    if (subscriptionIds.length === 0) return new Map();
    return this.prisma.withTenant(async (tx) => {
      const rows = await tx.billing_ledger.groupBy({
        by: ["order_id"],
        where: { tenant_id: tenantId, order_id: { in: subscriptionIds } },
        _sum: { amount_cents: true },
      });
      const map = new Map<string, bigint>();
      for (const row of rows) {
        if (row.order_id !== null) {
          map.set(row.order_id, row._sum.amount_cents ?? 0n);
        }
      }
      return map;
    });
  }

  /** 列表：tenant + 可选 period/status 过滤，按创建时间倒序分页。 */
  async listSubscriptions(input: ListSubscriptionsInput): Promise<{ total: number; items: SubscriptionRecord[] }> {
    const where: { tenant_id: string; period?: string; status?: SubscriptionState } = { tenant_id: input.tenantId };
    if (input.period !== undefined) where.period = input.period;
    if (input.status !== undefined) where.status = input.status;
    return this.prisma.withTenant(async (tx) => {
      const total = await tx.subscription.count({ where });
      const rows = await tx.subscription.findMany({
        where,
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      });
      return { total, items: rows.map(toRecord) };
    });
  }

  /** 撤单条件更新：仅 PENDING → CANCELLED；命中 0 行表示并发已被处理（调用方重读后 409）。 */
  async cancelIfPending(tenantId: string, subscriptionId: string): Promise<boolean> {
    return this.prisma.withTenant(async (tx) => {
      const res = await tx.subscription.updateMany({
        where: { tenant_id: tenantId, id: subscriptionId, status: "PENDING" },
        data: { status: "CANCELLED" },
      });
      return res.count > 0;
    });
  }

  /** 发票信息 upsert（tenant 维度唯一）；updated_at 由本方法维护（列可空，登记即写）。 */
  async upsertInvoiceProfile(tenantId: string, write: InvoiceProfileWrite): Promise<{ title: string; taxNo: string; email: string; updatedAt: Date | null }> {
    return this.prisma.withTenant(async (tx) => {
      const now = new Date();
      const row = await tx.invoice_profile.upsert({
        where: { tenant_id: tenantId },
        create: {
          tenant_id: tenantId,
          title: write.title,
          tax_no: write.taxNo,
          email: write.email,
          updated_by: write.updatedBy,
          created_at: now,
          updated_at: now,
        },
        update: {
          title: write.title,
          tax_no: write.taxNo,
          email: write.email,
          updated_by: write.updatedBy,
          updated_at: now,
        },
      });
      return { title: row.title, taxNo: row.tax_no, email: row.email, updatedAt: row.updated_at };
    });
  }

  async findInvoiceProfile(tenantId: string): Promise<{ title: string; taxNo: string; email: string; updatedAt: Date | null } | null> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.invoice_profile.findFirst({ where: { tenant_id: tenantId } });
      if (row === null) return null;
      return { title: row.title, taxNo: row.tax_no, email: row.email, updatedAt: row.updated_at };
    });
  }
}
