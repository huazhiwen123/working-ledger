// apps/api/src/modules/auth/dto/session.dto.ts —— W1 契约（Zod，接口唯一事实源）
import { z } from "zod";

/** 非 strict：未知字段（含 body.tenant_id）一律剥离，供 T-12 验证“被忽略”。 */
export const CreateSessionDto = z.object({
  userId: z.string().uuid(),
});

export type CreateSessionDto = z.infer<typeof CreateSessionDto>;

export const SessionResponseDto = z.object({
  token: z.string().min(1),
  expiresInSeconds: z.number().int().positive(),
});

export type SessionResponseDto = z.infer<typeof SessionResponseDto>;
