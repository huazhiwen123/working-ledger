// apps/api/src/adapters/_shared/errors.ts
// 适配器共享错误与基础守卫。只被 adapters/* 依赖，不依赖 modules/*。

export type AdapterErrorCode =
  | "UPSTREAM_TIMEOUT"
  | "UPSTREAM_REJECTED"
  | "VALIDATION_FAILED";

export class AdapterError extends Error {
  readonly code: AdapterErrorCode;
  readonly httpStatus: 504 | 502 | 422;
  readonly retryable: boolean;

  constructor(code: AdapterErrorCode, message: string) {
    super(message);
    this.name = "AdapterError";
    this.code = code;
    this.httpStatus = code === "UPSTREAM_TIMEOUT" ? 504 : code === "UPSTREAM_REJECTED" ? 502 : 422;
    this.retryable = code === "UPSTREAM_TIMEOUT";
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseJsonRecord(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function assertNonNegativeCents(value: bigint, field: string): void {
  if (typeof value !== "bigint" || value < 0n) {
    throw new AdapterError("VALIDATION_FAILED", `${field} must be non-negative bigint cents`);
  }
}

/** 禁止任何 PII 原文进入持久化或日志字段；只接受掩码/盲索引/摘要形态。 */
export function assertNoRawPiiKeys(payload: Readonly<Record<string, unknown>>): void {
  const forbidden = /^(id_?no|id_?card|phone|mobile|bank_?card|address|face_?url)$/i;
  for (const key of Object.keys(payload)) {
    if (forbidden.test(key)) {
      throw new AdapterError("VALIDATION_FAILED", "PII_IN_PAYLOAD");
    }
  }
}
