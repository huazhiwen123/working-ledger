// apps/api/src/adapters/pay/wxpay.fake.ts
// 端口 1 Fake：本地可重放回调，不连外网。
// 测试用：连续投递同一 event_id 5 次，回调控制器应只产生 1 条台账（幂等由 pay_event 保证）。
import { hmacSha256Hex } from "../_shared/crypto.js";
import { parseJsonRecord } from "../_shared/errors.js";
import type {
  Code2SessionResult,
  CreateOrderParams,
  CreateOrderResult,
  PayEvent,
  QueryOrderResult,
  RefundParams,
  WechatPort,
} from "./pay.port.js";

export interface WxPayFakeConfig {
  readonly testKey?: string;
  readonly fixedPrepayId?: string;
}

interface FakeOrder {
  readonly amountCents: bigint;
  paid: boolean;
  paidAt: Date | null;
}

export class WxPayFake implements WechatPort {
  private readonly orders = new Map<string, FakeOrder>();
  private readonly testKey: string;
  private readonly fixedPrepayId: string;
  readonly events: PayEvent[] = [];

  constructor(config: WxPayFakeConfig = {}) {
    this.testKey = config.testKey ?? "wxpay-fake-test-key";
    this.fixedPrepayId = config.fixedPrepayId ?? "fake-prepay-id";
  }

  async code2Session(code: string): Promise<Code2SessionResult> {
    await Promise.resolve();
    return { openId: `fake-openid-${code}` };
  }

  async createOrder(params: CreateOrderParams): Promise<CreateOrderResult> {
    await Promise.resolve();
    this.orders.set(params.orderId, { amountCents: params.amountCents, paid: false, paidAt: null });
    return {
      prepayId: this.fixedPrepayId,
      channelParams: {
        appId: "fake-appid",
        timeStamp: "1700000000",
        nonceStr: "fakenonce",
        package: `prepay_id=${this.fixedPrepayId}`,
        signType: "RSA",
        paySign: hmacSha256Hex(this.testKey, params.orderId),
      },
    };
  }

  async verifyAndDecrypt(
    headers: Readonly<Record<string, string>>,
    rawBody: Buffer,
  ): Promise<PayEvent | null> {
    await Promise.resolve();
    const signature = headers["x-fake-signature"];
    if (typeof signature !== "string") return null;
    const text = rawBody.toString("utf8");
    if (signature !== hmacSha256Hex(this.testKey, text)) return null;
    const obj = parseJsonRecord(text);
    const id = obj["id"];
    const orderId = obj["orderId"];
    const provider = obj["provider"];
    const type = obj["type"];
    const total = obj["amountCents"];
    if (
      typeof id !== "string" ||
      typeof orderId !== "string" ||
      typeof provider !== "string" ||
      typeof type !== "string" ||
      typeof total !== "string"
    ) {
      return null;
    }
    const event: PayEvent = {
      id,
      provider,
      type: type === "PAY_SUCCESS" || type === "REFUND_SUCCESS" ? type : "UNKNOWN",
      orderId,
      amountCents: BigInt(total),
      raw: obj,
    };
    this.events.push(event);
    return event;
  }

  /** 供测试手工投递或重放同一事件；返回带测试签名的请求头与报文。 */
  pushEvent(event: PayEvent): { readonly headers: Record<string, string>; readonly rawBody: Buffer } {
    const rawBody = Buffer.from(JSON.stringify(event), "utf8");
    return {
      headers: { "x-fake-signature": hmacSha256Hex(this.testKey, rawBody.toString("utf8")) },
      rawBody,
    };
  }

  async refund(params: RefundParams): Promise<{ refundId: string }> {
    await Promise.resolve();
    const order = this.orders.get(params.orderId);
    if (order === undefined) return { refundId: "fake-refund-unknown" };
    order.paid = false;
    return { refundId: `fake-refund-${params.orderId}` };
  }

  async queryOrder(orderId: string): Promise<QueryOrderResult> {
    await Promise.resolve();
    const order = this.orders.get(orderId);
    if (order === undefined) return { orderId, paid: false, paidAt: null };
    return { orderId, paid: order.paid, paidAt: order.paidAt };
  }

  markPaid(orderId: string): void {
    const order = this.orders.get(orderId);
    if (order !== undefined) {
      order.paid = true;
      order.paidAt = new Date();
    }
  }
}
