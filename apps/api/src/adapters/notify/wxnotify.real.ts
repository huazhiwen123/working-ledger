// apps/api/src/adapters/notify/wxnotify.real.ts
// 端口 5 真实实现：微信订阅消息 + 短信通道；PII 只传掩码引用，不落日志。
import { assertNoRawPiiKeys } from "../_shared/errors.js";
import { parseHttpJson, requestHttp, retryWithBackoff } from "../_shared/http.js";
import type { NotifyPort, NotifyResult, SendSmsParams, SendSubscribeParams } from "./notify.port.js";

export interface WxNotifyConfig {
  readonly subscribeEndpoint: string;
  readonly subscribeKey: string;
  readonly smsEndpoint: string;
  readonly smsKey: string;
  readonly timeoutMs?: number;
}

export class WxNotifyReal implements NotifyPort {
  constructor(private readonly config: WxNotifyConfig) {}

  async sendSubscribe(params: SendSubscribeParams): Promise<NotifyResult> {
    assertNoRawPiiKeys(params.data);
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: this.config.subscribeEndpoint,
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Api-Key": this.config.subscribeKey },
        body: JSON.stringify(params),
        timeoutMs: this.config.timeoutMs,
      }),
    );
    const json = parseHttpJson(result);
    const messageId = json["message_id"];
    return { messageId: typeof messageId === "string" ? messageId : "unknown" };
  }

  async sendSms(params: SendSmsParams): Promise<NotifyResult> {
    assertNoRawPiiKeys({ phoneMaskedRef: params.phoneMaskedRef });
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: this.config.smsEndpoint,
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Api-Key": this.config.smsKey },
        body: JSON.stringify({
          phone_masked_ref: params.phoneMaskedRef,
          template_code: params.templateCode,
        }),
        timeoutMs: this.config.timeoutMs,
      }),
    );
    const json = parseHttpJson(result);
    const messageId = json["message_id"];
    return { messageId: typeof messageId === "string" ? messageId : "unknown" };
  }
}
