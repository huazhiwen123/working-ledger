// packages/shared/src/errors.ts —— 代码 5-1
// 服务层不抛裸 Error，也不返回 null 表示失败；message 只放 code。

export const ERR = {
  // 认证（1xxx）
  AUTH_REQUIRED: 1001,
  AUTH_EXPIRED: 1002,
  AUTH_REVOKED: 1003,
  CSRF_INVALID: 1004,
  RATE_LIMITED: 1005,
  // 租户与权限（2xxx）
  TENANT_MISSING: 2001,
  PERM_DENIED: 2002,
  RESOURCE_NOT_FOUND: 2003,
  CROSS_TENANT: 2004,
  // 业务校验（3xxx）
  VALIDATION_FAILED: 3001,
  STATE_TRANSITION_ILLEGAL: 3002,
  IMPORT_ROW_INVALID: 3003,
  DUPLICATE_IMPORT: 3004,
  DUPLICATE_ENTRY: 3005,
  // 合规（4xxx）
  NON_NET_ITEM_FORBIDDEN: 4001,
  PAYER_TYPE_FORBIDDEN: 4002,
  PII_IN_PAYLOAD: 4003,
  // 外部依赖（5xxx）
  UPSTREAM_TIMEOUT: 5001,
  UPSTREAM_REJECTED: 5002,
} as const;

export type ErrCode = keyof typeof ERR;

export class AppError extends Error {
  constructor(
    readonly code: ErrCode,
    readonly httpStatus: number = 400,
    readonly detail?: Record<string, unknown>,
  ) {
    super(code);
    this.name = "AppError";
  }
}

export type Result<T> = { ok: true; data: T } | { ok: false; code: ErrCode; detail?: unknown };

export const ok = <T>(data: T): Result<T> => ({ ok: true, data });

export const fail = <T = never>(code: ErrCode, detail?: unknown): Result<T> => ({
  ok: false,
  code,
  ...(detail === undefined ? {} : { detail }),
});
