// apps/api/src/adapters/pay/wxpay.real.ts
// 端口 1 真实实现：微信小程序 JSAPI + 微信支付 v3（主动支付 + 手动续费）。
// 人工逐行复核（表 8-6 R13）：验签顺序、原始报文、超时、重试与幂等。
// 禁止委托代扣签约逻辑；业务模块只注入 WechatPort，不出现“微信”字样。
import { randomBytes } from "node:crypto";
import type {
  Code2SessionResult,
  CreateOrderParams,
  CreateOrderResult,
  PayEvent,
  PayEventType,
  QueryOrderResult,
  RefundParams,
  WechatPort,
} from "./pay.port.js";
import { decryptAesGcm, sha256Hex, signRsaSha256, verifyRsaSha256 } from "../_shared/crypto.js";
import { AdapterError, isRecord, parseJsonRecord } from "../_shared/errors.js";
import { parseHttpJson, requestHttp, retryWithBackoff } from "../_shared/http.js";

export interface WxPayConfig {
  readonly appId: string;
  readonly appSecret: string;
  readonly mchId: string;
  readonly apiV3Key: string;
  readonly merchantSerialNo: string;
  readonly merchantPrivateKeyPem: string;
  readonly platformPublicKeyPem: string;
  readonly notifyUrl: string;
  readonly timeoutMs?: number;
}

const PAY_BASE = "https://api.mch.weixin.qq.com";

function buildAuthHeader(
  config: WxPayConfig,
  method: "POST" | "GET",
  path: string,
  body: string,
): string {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = randomBytes(8).toString("hex");
  const message = `${method}\n${path}\n${timestamp}\n${nonce}\n${body}\n`;
  const signature = signRsaSha256(config.merchantPrivateKeyPem, message);
  return `WECHATPAY2-SHA256-RSA2048 mchid="${config.mchId}",nonce_str="${nonce}",signature="${signature}",timestamp="${timestamp}",serial_no="${config.merchantSerialNo}"`;
}

function mapEventType(rawType: string): PayEventType {
  if (rawType === "TRANSACTION.SUCCESS") return "PAY_SUCCESS";
  if (rawType === "REFUND.SUCCESS") return "REFUND_SUCCESS";
  return "UNKNOWN";
}

function decryptResource(config: WxPayConfig, rawBody: Buffer): string | null {
  const body = parseJsonRecord(rawBody.toString("utf8"));
  const resource = body["resource"];
  if (!isRecord(resource)) return null;
  const cipher = resource["ciphertext"];
  const cipherNonce = resource["nonce"];
  const tag = resource["tag"];
  const aad = resource["associated_data"];
  if (typeof cipher !== "string" || typeof cipherNonce !== "string" || typeof tag !== "string") {
    return null;
  }
  return decryptAesGcm({
    keyHex: Buffer.from(config.apiV3Key, "utf8").toString("hex"),
    nonce: cipherNonce,
    ciphertext: cipher,
    tag,
    aad: typeof aad === "string" ? aad : undefined,
  });
}

function parseDecryptedEvent(plain: string): PayEvent | null {
  const event = parseJsonRecord(plain);
  const id = event["id"];
  const orderId = event["out_trade_no"];
  if (typeof id !== "string" || typeof orderId !== "string") return null;
  const amountObj = event["amount"];
  const total = isRecord(amountObj) ? amountObj["total"] : undefined;
  return {
    id,
    provider: "WECHAT",
    type: mapEventType(typeof event["event_type"] === "string" ? event["event_type"] : ""),
    orderId,
    amountCents: typeof total === "number" ? BigInt(total) : 0n,
    raw: event,
  };
}

export class WxPayReal implements WechatPort {
  constructor(private readonly config: WxPayConfig) {}

  async code2Session(code: string): Promise<Code2SessionResult> {
    const qs = new URLSearchParams({
      appid: this.config.appId,
      secret: this.config.appSecret,
      js_code: code,
      grant_type: "authorization_code",
    });
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: `https://api.weixin.qq.com/sns/jscode2session?${qs.toString()}`,
        method: "GET",
        timeoutMs: this.config.timeoutMs,
      }),
    );
    const json = parseHttpJson(result);
    const openId = json["openid"];
    if (typeof openId !== "string" || openId.length === 0) {
      throw new AdapterError("UPSTREAM_REJECTED", "CODE2SESSION_FAILED");
    }
    const unionId = json["unionid"];
    return typeof unionId === "string" ? { openId, unionId } : { openId };
  }

  async createOrder(params: CreateOrderParams): Promise<CreateOrderResult> {
    const path = "/v3/pay/transactions/jsapi";
    const payload = JSON.stringify({
      appid: this.config.appId,
      mchid: this.config.mchId,
      description: params.subject,
      out_trade_no: params.orderId,
      notify_url: params.notifyUrl ?? this.config.notifyUrl,
      amount: { total: params.amountCents.toString(), currency: "CNY" },
      payer: { openid: params.openId ?? "" },
    });
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: `${PAY_BASE}${path}`,
        method: "POST",
        body: payload,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: buildAuthHeader(this.config, "POST", path, payload),
        },
        timeoutMs: this.config.timeoutMs,
      }),
    );
    const json = parseHttpJson(result);
    const prepayId = json["prepay_id"];
    if (typeof prepayId !== "string") throw new AdapterError("UPSTREAM_REJECTED", "PREPAY_FAILED");
    const timeStamp = Math.floor(Date.now() / 1000).toString();
    const nonceStr = randomBytes(8).toString("hex");
    const packageValue = `prepay_id=${prepayId}`;
    const signString = `${this.config.appId}\n${timeStamp}\n${nonceStr}\n${packageValue}\n`;
    return {
      prepayId,
      channelParams: {
        appId: this.config.appId,
        timeStamp,
        nonceStr,
        package: packageValue,
        signType: "RSA",
        paySign: signRsaSha256(this.config.merchantPrivateKeyPem, signString),
      },
    };
  }

  async verifyAndDecrypt(
    headers: Readonly<Record<string, string>>,
    rawBody: Buffer,
  ): Promise<PayEvent | null> {
    await Promise.resolve();
    const signature = headers["wechatpay-signature"];
    const timestamp = headers["wechatpay-timestamp"];
    const nonce = headers["wechatpay-nonce"];
    if (typeof signature !== "string" || typeof timestamp !== "string" || typeof nonce !== "string") {
      return null;
    }
    const signingString = `${timestamp}\n${nonce}\n${rawBody.toString("utf8")}\n`;
    if (!verifyRsaSha256(this.config.platformPublicKeyPem, signingString, signature)) return null;
    try {
      const plain = decryptResource(this.config, rawBody);
      return plain === null ? null : parseDecryptedEvent(plain);
    } catch {
      return null;
    }
  }

  async refund(params: RefundParams): Promise<{ refundId: string }> {
    const path = "/v3/refund/domestic/refunds";
    const payload = JSON.stringify({
      out_trade_no: params.orderId,
      out_refund_no: `RF-${params.orderId}-${sha256Hex(params.reason).slice(0, 8)}`,
      reason: params.reason,
      amount: { refund: params.amountCents.toString(), total: params.amountCents.toString(), currency: "CNY" },
    });
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: `${PAY_BASE}${path}`,
        method: "POST",
        body: payload,
        headers: {
          "Content-Type": "application/json",
          Authorization: buildAuthHeader(this.config, "POST", path, payload),
        },
        timeoutMs: this.config.timeoutMs,
      }),
    );
    const json = parseHttpJson(result);
    const refundId = json["refund_id"];
    if (typeof refundId !== "string") throw new AdapterError("UPSTREAM_REJECTED", "REFUND_FAILED");
    return { refundId };
  }

  async queryOrder(orderId: string): Promise<QueryOrderResult> {
    const qs = new URLSearchParams({ mchid: this.config.mchId });
    const path = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(orderId)}?${qs.toString()}`;
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: `${PAY_BASE}${path}`,
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: buildAuthHeader(this.config, "GET", path, ""),
        },
        timeoutMs: this.config.timeoutMs,
      }),
    );
    const json = parseHttpJson(result);
    const tradeState = json["trade_state"];
    const successTime = json["success_time"];
    return {
      orderId,
      paid: tradeState === "SUCCESS",
      paidAt: typeof successTime === "string" ? new Date(successTime) : null,
    };
  }
}
