// apps/api/src/modules/auth/dto/session.dto.ts —— W2 契约（Zod，接口唯一事实源）
import { z } from "zod";

/** 非 strict：未知字段（含 body.tenant_id）一律剥离，供 T-12 验证“被忽略”。 */
export const CreateSessionDto = z.object({
  userId: z.string().uuid(),
});

export type CreateSessionDto = z.infer<typeof CreateSessionDto>;

/** 小程序 wx.login 拿到的临时 code，换取 openId（code2Session）。 */
export const WechatLoginDto = z.object({
  code: z.string().min(1).max(128),
});

export type WechatLoginDto = z.infer<typeof WechatLoginDto>;

export const SessionResponseDto = z.object({
  token: z.string().min(1),
  expiresInSeconds: z.number().int().positive(),
  csrfToken: z.string().min(1),
});

export type SessionResponseDto = z.infer<typeof SessionResponseDto>;
