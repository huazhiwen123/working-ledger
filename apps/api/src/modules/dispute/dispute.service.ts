// apps/api/src/modules/dispute/dispute.service.ts —— 跨模块唯一入口（AGENTS 0-6：只暴露 service 方法）
// 建单由 recon-respond 在同事务中调用；本模块不直读 recon_diff（避免模块循环依赖）。
import { Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { DisputeRepository } from "./dispute.repository.js";
import { DEFAULT_DISPUTE_SLA_HOURS, type DisputeRecord, type OpenDisputeTxInput } from "./dispute-records.js";

@Injectable()
export class DisputeService {
  constructor(@Inject(DisputeRepository) private readonly repo: DisputeRepository) {}

  /** 在调用方事务内按 (tenant_id, diff_id) 幂等建单，默认 escalate_at = now + 72h。 */
  async openForDiffInTx(tx: Prisma.TransactionClient, input: OpenDisputeTxInput): Promise<DisputeRecord> {
    const escalateAt = input.escalateAt ?? new Date(Date.now() + DEFAULT_DISPUTE_SLA_HOURS * 3_600_000);
    return this.repo.openForDiff(tx, { ...input, escalateAt });
  }
}
