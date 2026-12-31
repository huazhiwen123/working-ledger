// apps/api/src/adapters/realname/vendor.real.ts
// 端口 2 真实实现：持牌实名核验服务商（合规能力外包，不自建核验）。
// PII 纪律：证件原文仅在 verify 调用栈内瞬时存在，不落库、不写日志、不进异常消息。
import { hmacSha256Hex } from "../_shared/crypto.js";
import { AdapterError } from "../_shared/errors.js";
import { parseHttpJson, requestHttp, retryWithBackoff } from "../_shared/http.js";
import type { BlindingRef, RealNamePort, RealNameVerifyParams, VerifyStatus } from "./realname.port.js";

export interface RealNameVendorConfig {
  readonly endpoint: string;
  readonly apiKey: string;
  readonly blindingKey: string;
  readonly timeoutMs?: number;
}

export class RealNameVendorReal implements RealNamePort {
  constructor(private readonly config: RealNameVendorConfig) {}

  private makeBlinding(params: RealNameVerifyParams): string {
    return hmacSha256Hex(
      this.config.blindingKey,
      `${params.tenantId}|${params.supplierId}|${params.idNo}`,
    );
  }

  async verify(params: RealNameVerifyParams): Promise<BlindingRef> {
    const blinding = this.makeBlinding(params);
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: `${this.config.endpoint}/v1/verify`,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Api-Key": this.config.apiKey,
        },
        body: JSON.stringify({
          tenant_ref: params.tenantId,
          supplier_ref: params.supplierId,
          name: params.name,
          id_no: params.idNo,
          blinding,
        }),
        timeoutMs: this.config.timeoutMs,
      }),
    );
    const json = parseHttpJson(result);
    const verified = json["verified"] === true;
    if (!verified) throw new AdapterError("UPSTREAM_REJECTED", "REALNAME_VERIFY_REJECTED");
    return { blinding, verified: true, verifiedAt: new Date() };
  }

  async queryVerifyId(blinding: string): Promise<VerifyStatus> {
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: `${this.config.endpoint}/v1/verify/${encodeURIComponent(blinding)}`,
        method: "GET",
        headers: { "X-Api-Key": this.config.apiKey },
        timeoutMs: this.config.timeoutMs,
      }),
    );
    const json = parseHttpJson(result);
    const verifiedAtRaw = json["verified_at"];
    return {
      verified: json["verified"] === true,
      verifiedAt: typeof verifiedAtRaw === "string" ? new Date(verifiedAtRaw) : null,
    };
  }
}
