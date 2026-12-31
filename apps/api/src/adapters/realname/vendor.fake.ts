// apps/api/src/adapters/realname/vendor.fake.ts
// 端口 2 Fake：固定通过，返回确定性 HMAC 盲索引，不连外网、不存证件原文。
import { hmacSha256Hex } from "../_shared/crypto.js";
import type { BlindingRef, RealNamePort, RealNameVerifyParams, VerifyStatus } from "./realname.port.js";

export interface RealNameFakeConfig {
  readonly blindingKey?: string;
  readonly rejectIds?: readonly string[];
}

export class RealNameVendorFake implements RealNamePort {
  private readonly blindingKey: string;
  private readonly rejectIds: readonly string[];
  private readonly verified = new Map<string, Date>();

  constructor(config: RealNameFakeConfig = {}) {
    this.blindingKey = config.blindingKey ?? "realname-fake-blinding-key";
    this.rejectIds = config.rejectIds ?? [];
  }

  async verify(params: RealNameVerifyParams): Promise<BlindingRef> {
    await Promise.resolve();
    const blinding = hmacSha256Hex(
      this.blindingKey,
      `${params.tenantId}|${params.supplierId}|${params.idNo}`,
    );
    const verified = !this.rejectIds.includes(params.idNo);
    if (verified) this.verified.set(blinding, new Date());
    return { blinding, verified, verifiedAt: verified ? new Date() : new Date(0) };
  }

  async queryVerifyId(blinding: string): Promise<VerifyStatus> {
    await Promise.resolve();
    const at = this.verified.get(blinding);
    return { verified: at !== undefined, verifiedAt: at ?? null };
  }
}
