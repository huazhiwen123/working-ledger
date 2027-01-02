// apps/api/test/unit/w7-billing-fixtures.ts —— W7 订阅/发票服务单测夹具（Fake，不碰 DB）
import type { Prisma } from "@prisma/client";
import { WxPayFake } from "../../src/adapters/pay/wxpay.fake.js";
import type { CreateOrderParams, CreateOrderResult, WechatPort } from "../../src/adapters/pay/pay.port.js";
import type { PrismaService } from "../../src/common/prisma.service.js";
import type { SecurityEventInput, SecurityEventService } from "../../src/common/security-event.js";
import { BillingService } from "../../src/modules/billing/billing.service.js";
import { BillingRepository, type InsertSubscriptionInput, type InvoiceProfileWrite, type ListSubscriptionsInput } from "../../src/modules/billing/billing.repository.js";
import type { InvoiceProfileRecord, SubscriptionRecord } from "../../src/modules/billing/billing-records.js";

export const NOW = new Date("2027-01-10T02:00:00.000Z"); // +08:00 = 2027-01-10 10:00
export const TENANT_ID = "11111111-1111-4111-8111-111111111111";
export const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const SUBSCRIPTION_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";

export function subRecord(over: Partial<SubscriptionRecord> = {}): SubscriptionRecord {
  return {
    id: SUBSCRIPTION_ID,
    tenantId: TENANT_ID,
    planCode: "STANDARD",
    period: "2027-01",
    amountCents: 199900n,
    prepayRatioBp: 5000,
    status: "PENDING",
    paidAt: null,
    expiresAt: null,
    createdAt: NOW,
    ...over,
  };
}

export function invoiceRecord(over: Partial<InvoiceProfileRecord> = {}): InvoiceProfileRecord {
  return {
    title: "某某食品有限公司",
    taxNo: "91350100M000100Y43",
    email: "invoice@example.com",
    updatedAt: NOW,
    ...over,
  };
}

export class FakeBillingRepo extends BillingRepository {
  insertInputs: InsertSubscriptionInput[] = [];
  insertResult: SubscriptionRecord | null = subRecord();
  found: SubscriptionRecord | null = subRecord();
  paidMap = new Map<string, bigint>();
  listInputs: ListSubscriptionsInput[] = [];
  listResult: { total: number; items: SubscriptionRecord[] } = { total: 0, items: [] };
  cancelOk = true;
  cancelCalls: string[] = [];
  upsertInputs: InvoiceProfileWrite[] = [];
  invoice: InvoiceProfileRecord | null = null;

  constructor() {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
    super({} as PrismaService);
  }

  insertSubscription(_tx: Prisma.TransactionClient, input: InsertSubscriptionInput): Promise<SubscriptionRecord | null> {
    this.insertInputs.push(input);
    if (this.insertResult === null) return Promise.resolve(null);
    return Promise.resolve({ ...this.insertResult, planCode: input.planCode, period: input.period, amountCents: input.amountCents, prepayRatioBp: input.prepayRatioBp });
  }

  findSubscription(): Promise<SubscriptionRecord | null> {
    return Promise.resolve(this.found);
  }

  paidCentsByOrder(): Promise<Map<string, bigint>> {
    return Promise.resolve(new Map(this.paidMap));
  }

  listSubscriptions(input: ListSubscriptionsInput): Promise<{ total: number; items: SubscriptionRecord[] }> {
    this.listInputs.push(input);
    return Promise.resolve(this.listResult);
  }

  cancelIfPending(_tenantId: string, subscriptionId: string): Promise<boolean> {
    this.cancelCalls.push(subscriptionId);
    return Promise.resolve(this.cancelOk);
  }

  upsertInvoiceProfile(_tenantId: string, write: InvoiceProfileWrite): Promise<InvoiceProfileRecord> {
    this.upsertInputs.push(write);
    const record = { title: write.title, taxNo: write.taxNo, email: write.email, updatedAt: NOW };
    this.invoice = record;
    return Promise.resolve(record);
  }

  findInvoiceProfile(): Promise<InvoiceProfileRecord | null> {
    return Promise.resolve(this.invoice);
  }
}

export class RecordingFakePay implements WechatPort {
  readonly createOrderInputs: CreateOrderParams[] = [];
  result: CreateOrderResult = {
    prepayId: "fake-prepay-id",
    channelParams: { appId: "fake-appid", timeStamp: "1700000000", nonceStr: "fakenonce", package: "prepay_id=fake-prepay-id", signType: "RSA", paySign: "fake-sign" },
  };

  createOrder(params: CreateOrderParams): Promise<CreateOrderResult> {
    this.createOrderInputs.push(params);
    return Promise.resolve(this.result);
  }

  // 本步骤不触达；显式失败以防误用
  code2Session(): Promise<never> { return Promise.reject(new Error("NOT_USED_IN_BILLING_TESTS")); }
  verifyAndDecrypt(): Promise<null> { return Promise.reject(new Error("NOT_USED_IN_BILLING_TESTS")); }
  refund(): Promise<never> { return Promise.reject(new Error("NOT_USED_IN_BILLING_TESTS")); }
  queryOrder(): Promise<never> { return Promise.reject(new Error("NOT_USED_IN_BILLING_TESTS")); }
}

export class FakePrisma {
  withTenant<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return fn({} as Prisma.TransactionClient);
  }
}

export class FakeSecurity {
  events: SecurityEventInput[] = [];
  record(input: SecurityEventInput): Promise<void> {
    this.events.push(input);
    return Promise.resolve();
  }
}

export function makeBillingService(): {
  service: BillingService;
  repo: FakeBillingRepo;
  pay: RecordingFakePay;
  prisma: FakePrisma;
  security: FakeSecurity;
} {
  const repo = new FakeBillingRepo();
  const pay = new RecordingFakePay();
  const prisma = new FakePrisma();
  const security = new FakeSecurity();
  return {
    service: new BillingService(repo, prisma as unknown as PrismaService, security as unknown as SecurityEventService, pay),
    repo,
    pay,
    prisma,
    security,
  };
}

// 兼容既有体例：部分用例直接用 WxPayFake 断言默认行为
export { WxPayFake };
