// apps/api/src/adapters/notify/wxnotify.fake.ts
// 端口 5 Fake：内存发件箱供测试断言，不连外网。
import type {
  NotifyPort,
  NotifyResult,
  SendSmsParams,
  SendSubscribeParams,
} from "./notify.port.js";

type OutboxItem =
  | { readonly kind: "SUBSCRIBE"; readonly params: SendSubscribeParams }
  | { readonly kind: "SMS"; readonly params: SendSmsParams };

export class WxNotifyFake implements NotifyPort {
  readonly outbox: OutboxItem[] = [];

  async sendSubscribe(params: SendSubscribeParams): Promise<NotifyResult> {
    await Promise.resolve();
    this.outbox.push({ kind: "SUBSCRIBE", params });
    return { messageId: `fake-sub-${String(this.outbox.length)}` };
  }

  async sendSms(params: SendSmsParams): Promise<NotifyResult> {
    await Promise.resolve();
    this.outbox.push({ kind: "SMS", params });
    return { messageId: `fake-sms-${String(this.outbox.length)}` };
  }

  listOutbox(): readonly OutboxItem[] {
    return this.outbox;
  }
}
