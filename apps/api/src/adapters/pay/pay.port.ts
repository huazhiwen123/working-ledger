// apps/api/src/adapters/pay/pay.port.ts
// 端口 1/7：微信登录与支付（对应报告 WechatPort / 架构规范代码 5-14 PayPort）。
// 依赖纪律 R4：本文件不得 import 任何 modules/*。
// 计费口径：主动支付 + 手动续费，不开委托代扣；金额一律 bigint「分」。

export const WECHAT_PORT = Symbol.for("wl.adapters.pay.WechatPort");

export interface Code2SessionResult {
  readonly openId: string;
  readonly unionId?: string;
}

export interface CreateOrderParams {
  readonly orderId: string;
  readonly amountCents: bigint;
  readonly subject: string;
  readonly openId?: string;
  readonly notifyUrl?: string;
}

export interface CreateOrderResult {
  readonly prepayId: string;
  readonly channelParams: Readonly<Record<string, string>>;
}

export type PayEventType = "PAY_SUCCESS" | "REFUND_SUCCESS" | "UNKNOWN";

/** 验签解密后的标准化回调事件；id 即 event_id，为唯一幂等键。 */
export interface PayEvent {
  readonly id: string;
  readonly provider: string;
  readonly type: PayEventType;
  readonly orderId: string;
  readonly amountCents: bigint;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface RefundParams {
  readonly orderId: string;
  readonly amountCents: bigint;
  readonly reason: string;
}

export interface QueryOrderResult {
  readonly orderId: string;
  readonly paid: boolean;
  readonly paidAt: Date | null;
}

export interface WechatPort {
  code2Session(code: string): Promise<Code2SessionResult>;
  createOrder(params: CreateOrderParams): Promise<CreateOrderResult>;
  /** 验签失败返回 null（控制器回 401 且不落库），绝不抛原始报文进日志。 */
  verifyAndDecrypt(
    headers: Readonly<Record<string, string>>,
    rawBody: Buffer,
  ): Promise<PayEvent | null>;
  refund(params: RefundParams): Promise<{ refundId: string }>;
  queryOrder(orderId: string): Promise<QueryOrderResult>;
}
