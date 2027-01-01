// apps/api/src/modules/dispute/dispute.repository.ts —— 争议单与证据写入（仅本模块 import）
// 建单在调用方已开启的事务句柄上操作，保证与 recon_diff 响应更新同事务；
// 用 ON CONFLICT DO NOTHING RETURNING + 回读实现一 diff 一单幂等（PG 事务内不会因冲突中止）。
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { Prisma, type dispute } from "@prisma/client";
import { PrismaService } from "../../common/prisma.service.js";
import {
  toDisputeRecord,
  toEvidenceRecord,
  type DisputeRecord,
  type EvidenceRecord,
  type OpenDisputeInput,
} from "./dispute-records.js";

export interface AppendEvidenceInput {
  readonly tenantId: string;
  readonly disputeId: string;
  readonly uploadedBy: string;
  readonly objectKey: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

@Injectable()
export class DisputeRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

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

  /** 供应商可见性定位：tenant + dispute + 绑定 supplier 三元组，防他商探测。 */
  async findForSupplier(tenantId: string, disputeId: string, supplierId: string): Promise<DisputeRecord | null> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.dispute.findFirst({
        where: { tenant_id: tenantId, id: disputeId, supplier_id: supplierId },
      });
      return row === null ? null : toDisputeRecord(row);
    });
  }

  async countEvidence(tenantId: string, disputeId: string): Promise<number> {
    return this.prisma.withTenant(async (tx) =>
      tx.dispute_evidence.count({ where: { tenant_id: tenantId, dispute_id: disputeId } }),
    );
  }

  async findEvidenceBySha(tenantId: string, disputeId: string, sha256: string): Promise<EvidenceRecord | null> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.dispute_evidence.findFirst({
        where: { tenant_id: tenantId, dispute_id: disputeId, sha256 },
        orderBy: { created_at: "asc" },
      });
      return row === null ? null : toEvidenceRecord(row);
    });
  }

  async findEvidence(tenantId: string, disputeId: string, evidenceId: string): Promise<EvidenceRecord | null> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.dispute_evidence.findFirst({
        where: { tenant_id: tenantId, dispute_id: disputeId, id: evidenceId },
      });
      return row === null ? null : toEvidenceRecord(row);
    });
  }

  /** 同事务追加证据：条件更新争议状态 + evidence_refs 数组追加 + 证据行插入；任一失败整体回滚。 */
  async appendEvidenceInTx(tx: Prisma.TransactionClient, input: AppendEvidenceInput): Promise<EvidenceRecord> {
    const updated = await tx.$queryRaw<Array<{ status: string }>>`
      UPDATE "dispute"
      SET status = 'EVIDENCE'::"DisputeStatus",
          evidence_refs = evidence_refs || ${input.objectKey}::text,
          updated_at = now()
      WHERE "tenant_id" = ${input.tenantId}::uuid AND "id" = ${input.disputeId}::uuid
        AND status IN ('OPEN'::"DisputeStatus", 'EVIDENCE'::"DisputeStatus")
      RETURNING status::text AS status`;
    if (updated.length !== 1) throw new Error("DISPUTE_STATUS_CONFLICT");
    const row = await tx.dispute_evidence.create({
      data: {
        id: randomUUID(),
        tenant_id: input.tenantId,
        dispute_id: input.disputeId,
        uploaded_by: input.uploadedBy,
        object_key: input.objectKey,
        content_type: input.contentType,
        size_bytes: input.sizeBytes,
        sha256: input.sha256,
      },
    });
    return toEvidenceRecord(row);
  }
}
