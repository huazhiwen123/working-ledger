// apps/api/src/adapters/notify/notify.port.ts
// 端口 5/7：通知（微信订阅消息 + 短信通道）。
// 依赖纪律 R4：本文件不得 import 任何 modules/*。
// PII 纪律：只传掩码引用 phoneMaskedRef，禁止传明文手机号，禁止写日志正文。

export const NOTIFY_PORT = Symbol.for("wl.adapters.notify.NotifyPort");

export interface SendSubscribeParams {
  readonly openId: string;
  readonly templateCode: string;
  readonly data: Readonly<Record<string, string>>;
}

export interface SendSmsParams {
  readonly phoneMaskedRef: string;
  readonly templateCode: string;
}

export interface NotifyResult {
  readonly messageId: string;
}

export interface NotifyPort {
  sendSubscribe(params: SendSubscribeParams): Promise<NotifyResult>;
  sendSms(params: SendSmsParams): Promise<NotifyResult>;
}
