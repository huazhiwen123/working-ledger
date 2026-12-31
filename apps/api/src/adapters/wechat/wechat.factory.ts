// apps/api/src/adapters/wechat/wechat.factory.ts
// 按环境选微信端口实现：本地/测试用 fake（不连外网），prod 且配置了 AppSecret 才用 real。
// 依赖纪律 R4：只依赖 adapters 自身，不 import modules/*。
import { WxPayFake } from "../pay/wxpay.fake.js";
import { WxPayReal } from "../pay/wxpay.real.js";
import type { WechatPort } from "../pay/pay.port.js";

export function createWechatPort(env: NodeJS.ProcessEnv = process.env): WechatPort {
  const appSecret = env.WECHAT_APPSECRET;
  if (env.NODE_ENV !== "prod" || !appSecret) return new WxPayFake();
  return new WxPayReal({
    appId: env.WECHAT_APPID ?? "",
    appSecret,
    mchId: env.WECHAT_PAY_MCHID ?? "",
    apiV3Key: env.WECHAT_API_V3_KEY ?? "",
    merchantSerialNo: env.WECHAT_MERCHANT_SERIAL_NO ?? "",
    merchantPrivateKeyPem: env.WECHAT_MERCHANT_PRIVATE_KEY_PEM ?? "",
    platformPublicKeyPem: env.WECHAT_PLATFORM_PUBLIC_KEY_PEM ?? "",
    notifyUrl: env.WECHAT_NOTIFY_URL ?? "",
  });
}
