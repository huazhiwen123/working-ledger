// apps/api/src/adapters/storage/storage.port.ts
// 端口 4/7：对象存储（S3 兼容：SeaweedFS Apache 2.0 或云 COS/OSS，不押注 MinIO）。
// 依赖纪律 R4：本文件不得 import 任何 modules/*。
// 安全约束：私有桶禁止匿名访问；签名 URL TTL 上限 600 秒（≤10 分钟），超限必须拒绝。

export const STORAGE_PORT = Symbol.for("wl.adapters.storage.StoragePort");

export const MAX_SIGNED_URL_TTL_SECONDS = 600;
export const DEFAULT_SIGNED_URL_TTL_SECONDS = 600;

export interface PutPrivateParams {
  readonly key: string;
  readonly buffer: Buffer;
  readonly contentType: string;
}

export interface PutPrivateResult {
  readonly key: string;
  readonly sha256: string;
}

export interface GetSignedUrlParams {
  readonly key: string;
  readonly ttlSeconds?: number;
}

export interface GetSignedUrlResult {
  readonly url: string;
  readonly expiresAt: Date;
}

export interface StoragePort {
  putPrivate(params: PutPrivateParams): Promise<PutPrivateResult>;
  /** 实现须校验 ttlSeconds <= MAX_SIGNED_URL_TTL_SECONDS，否则抛 VALIDATION_FAILED。 */
  getSignedUrl(params: GetSignedUrlParams): Promise<GetSignedUrlResult>;
  delete(params: { readonly key: string }): Promise<void>;
}
