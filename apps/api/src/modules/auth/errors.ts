// apps/api/src/modules/auth/errors.ts —— 模块内错误码常量（沿用共享 ERR，不新增码）
export const AUTH_ERRORS = {
  NO_IDENTITY: "AUTH_REQUIRED",
  SESSION_EXPIRED: "AUTH_EXPIRED",
  SESSION_REVOKED: "AUTH_REVOKED",
} as const;

export type AuthErrorCode = (typeof AUTH_ERRORS)[keyof typeof AUTH_ERRORS];
