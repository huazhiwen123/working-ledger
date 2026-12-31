// apps/api/src/adapters/settlement/evidence.real.ts
// 端口 6 真实实现：【发薪边界】只读核验汇总级结算完成凭证，不承担任何资金划转。
import { timingSafeEqual } from "node:crypto";
import { parseHttpJson, requestHttp, retryWithBackoff } from "../_shared/http.js";
import type {
  SettlementEvidence,
  SettlementEvidencePort,
  SettlementEvidenceQuery,
} from "./settlement.port.js";

export interface SettlementEvidenceConfig {
  readonly endpoint: string;
  readonly apiKey: string;
  readonly timeoutMs?: number;
}

function parseEvidence(body: Record<string, unknown>): SettlementEvidence | null {
  const evidenceId = body["evidence_id"];
  const tenantId = body["tenant_id"];
  const period = body["period"];
  const supplierId = body["supplier_id"];
  const headcount = body["confirmed_headcount"];
  const amount = body["confirmed_amount_cents"];
  const settledAt = body["settled_at"];
  const digest = body["digest"];
  if (
    typeof evidenceId !== "string" ||
    typeof tenantId !== "string" ||
    typeof period !== "string" ||
    typeof supplierId !== "string" ||
    typeof headcount !== "number" ||
    typeof amount !== "string" ||
    typeof settledAt !== "string" ||
    typeof digest !== "string"
  ) {
    return null;
  }
  return {
    evidenceId,
    tenantId,
    period,
    supplierId,
    confirmedHeadcount: headcount,
    confirmedAmountCents: BigInt(amount),
    settledAt: new Date(settledAt),
    digest,
  };
}

export class SettlementEvidenceReal implements SettlementEvidencePort {
  constructor(private readonly config: SettlementEvidenceConfig) {}

  async fetchEvidence(params: SettlementEvidenceQuery): Promise<SettlementEvidence | null> {
    const qs = new URLSearchParams({
      tenant: params.tenantId,
      period: params.period,
      supplier: params.supplierId,
    });
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: `${this.config.endpoint}/v1/settlement-evidence?${qs.toString()}`,
        method: "GET",
        headers: { "X-Api-Key": this.config.apiKey },
        timeoutMs: this.config.timeoutMs,
      }),
    );
    if (result.status === 404) return null;
    const json = parseHttpJson(result);
    return parseEvidence(json);
  }

  async verifyDigest(evidenceId: string, digest: string): Promise<boolean> {
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: `${this.config.endpoint}/v1/settlement-evidence/${encodeURIComponent(evidenceId)}/digest`,
        method: "GET",
        headers: { "X-Api-Key": this.config.apiKey },
        timeoutMs: this.config.timeoutMs,
      }),
    );
    if (result.status === 404) return false;
    const json = parseHttpJson(result);
    const expected = json["digest"];
    if (typeof expected !== "string") return false;
    const a = Buffer.from(expected, "hex");
    const b = Buffer.from(digest, "hex");
    return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
  }
}
