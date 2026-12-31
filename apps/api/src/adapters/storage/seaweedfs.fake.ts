// apps/api/src/adapters/storage/seaweedfs.fake.ts
// 端口 4 Fake：内存私有桶；签名 URL 固定 600 秒，超限抛 VALIDATION_FAILED。
import { sha256Hex } from "../_shared/crypto.js";
import { AdapterError } from "../_shared/errors.js";
import {
  DEFAULT_SIGNED_URL_TTL_SECONDS,
  MAX_SIGNED_URL_TTL_SECONDS,
  type GetSignedUrlParams,
  type GetSignedUrlResult,
  type PutPrivateParams,
  type PutPrivateResult,
  type StoragePort,
} from "./storage.port.js";

export class SeaweedFsFake implements StoragePort {
  private readonly objects = new Map<string, Buffer>();

  async putPrivate(params: PutPrivateParams): Promise<PutPrivateResult> {
    await Promise.resolve();
    this.objects.set(params.key, params.buffer);
    return { key: params.key, sha256: sha256Hex(params.buffer) };
  }

  async getSignedUrl(params: GetSignedUrlParams): Promise<GetSignedUrlResult> {
    await Promise.resolve();
    const ttl = params.ttlSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS;
    if (ttl <= 0 || ttl > MAX_SIGNED_URL_TTL_SECONDS) {
      throw new AdapterError("VALIDATION_FAILED", "SIGNED_URL_TTL_EXCEEDED");
    }
    const expiresAt = new Date(Date.now() + ttl * 1000);
    return {
      url: `https://fake.storage.local/${encodeURIComponent(params.key)}?exp=${String(expiresAt.getTime())}`,
      expiresAt,
    };
  }

  async delete(params: { readonly key: string }): Promise<void> {
    await Promise.resolve();
    this.objects.delete(params.key);
  }

  listKeys(): string[] {
    return [...this.objects.keys()];
  }

  read(key: string): Buffer | undefined {
    return this.objects.get(key);
  }
}
