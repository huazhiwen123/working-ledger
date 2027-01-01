// apps/api/src/modules/dispute/dispute.repository.ts —— 争议单写入（仅本模块 import）
// 在调用方已开启的事务句柄上操作，保证与 recon_diff 响应更新同事务；
// 用 ON CONFLICT DO NOTHING RETURNING + 回读实现一 diff 一单幂等（PG 事务内不会因冲突中止）。
import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { Prisma, type dispute } from "@prisma/client";
import { toDisputeRecord, type DisputeRecord, type OpenDisputeInput } from "./dispute-records.js";

@Injectable()
export class DisputeRepository {
  /** 同事务幂等建单：唯一键 (tenant_id, diff_id) 已存在则回读既有单。 */
  async openForDiff(tx: Prisma.TransactionClient, input: OpenDisputeInput): Promise<DisputeRecord> {
    const id = randomUUID();
    const inserted = await tx.$queryRaw<dispute[]>`
      INSERT INTO "dispute" ("id", "tenant_id", "diff_id", "supplier_id", "opened_by", "reason", "status", "evidence_refs", "escalate_at", "created_at", "updated_at")
      VALUES (${id}::uuid, ${input.tenantId}::uuid, ${input.diffId}::uuid, ${input.supplierId}::uuid,
              ${input.openedBy}::uuid, ${input.reason}, 'OPEN'::"DisputeStatus", '{}'::text[], ${input.escalateAt},
              now(), now())
      ON CONFLICT ("tenant_id", "diff_id") DO NOTHING
      RETURNING *`;
    const row = inserted[0] ?? await tx.dispute.findFirst({
      where: { tenant_id: input.tenantId, diff_id: input.diffId },
    });
    if (row === null) throw new Error("DISPUTE_OPEN_FAILED");
    return toDisputeRecord(row);
  }
}
