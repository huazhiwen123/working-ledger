// apps/api/src/adapters/settlement/evidence.fake.ts
// 端口 6 Fake：内存汇总级凭证；只读查询，无资金划转方法。
import { sha256Hex } from "../_shared/crypto.js";
import type {
  SettlementEvidence,
  SettlementEvidencePort,
  SettlementEvidenceQuery,
} from "./settlement.port.js";

export class SettlementEvidenceFake implements SettlementEvidencePort {
  private readonly evidences = new Map<string, SettlementEvidence>();

  putEvidence(evidence: SettlementEvidence): void {
    this.evidences.set(evidence.evidenceId, evidence);
  }

  async fetchEvidence(params: SettlementEvidenceQuery): Promise<SettlementEvidence | null> {
    await Promise.resolve();
    for (const item of this.evidences.values()) {
      if (
        item.tenantId === params.tenantId &&
        item.period === params.period &&
        item.supplierId === params.supplierId
      ) {
        return item;
      }
    }
    return null;
  }

  async verifyDigest(evidenceId: string, digest: string): Promise<boolean> {
    await Promise.resolve();
    const item = this.evidences.get(evidenceId);
    if (item === undefined) return false;
    return sha256Hex(item.digest) === sha256Hex(digest);
  }
}
