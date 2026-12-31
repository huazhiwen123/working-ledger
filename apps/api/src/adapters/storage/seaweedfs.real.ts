// apps/api/src/adapters/storage/seaweedfs.real.ts
// 端口 4 真实实现：SeaweedFS（Apache 2.0，S3 兼容）；亦可换云 COS/OSS 仅改此文件。
// 硬约束：私有桶禁止匿名访问；签名 URL ≤600 秒，超限直接拒绝。
import { sha256Hex } from "../_shared/crypto.js";
import { AdapterError } from "../_shared/errors.js";
import { parseHttpJson, requestHttp, retryWithBackoff } from "../_shared/http.js";
import { objectUrl, presignGetUrl, signHeaders, type SigV4Config } from "../_shared/sigv4.js";
import {
  DEFAULT_SIGNED_URL_TTL_SECONDS,
  MAX_SIGNED_URL_TTL_SECONDS,
  type GetSignedUrlParams,
  type GetSignedUrlResult,
  type PutPrivateParams,
  type PutPrivateResult,
  type StoragePort,
} from "./storage.port.js";

export interface SeaweedFsConfig extends SigV4Config {
  readonly timeoutMs?: number;
}

export class SeaweedFsReal implements StoragePort {
  constructor(private readonly config: SeaweedFsConfig) {}

  async putPrivate(params: PutPrivateParams): Promise<PutPrivateResult> {
    const digest = sha256Hex(params.buffer);
    const headers = signHeaders({
      config: this.config,
      method: "PUT",
      key: params.key,
      payloadSha256: digest,
    });
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: objectUrl(this.config, params.key),
        method: "PUT",
        headers: { ...headers, "Content-Type": params.contentType },
        body: params.buffer,
        timeoutMs: this.config.timeoutMs,
      }),
    );
    parseHttpJson(result);
    return { key: params.key, sha256: digest };
  }

  async getSignedUrl(params: GetSignedUrlParams): Promise<GetSignedUrlResult> {
    await Promise.resolve();
    const ttl = params.ttlSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS;
    if (ttl <= 0 || ttl > MAX_SIGNED_URL_TTL_SECONDS) {
      throw new AdapterError("VALIDATION_FAILED", "SIGNED_URL_TTL_EXCEEDED");
    }
    const url = presignGetUrl({ config: this.config, key: params.key, ttlSeconds: ttl });
    return { url, expiresAt: new Date(Date.now() + ttl * 1000) };
  }

  async delete(params: { readonly key: string }): Promise<void> {
    const emptyHash = sha256Hex("");
    const headers = signHeaders({
      config: this.config,
      method: "DELETE",
      key: params.key,
      payloadSha256: emptyHash,
    });
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: objectUrl(this.config, params.key),
        method: "DELETE",
        headers,
        timeoutMs: this.config.timeoutMs,
      }),
    );
    parseHttpJson(result);
  }
}
