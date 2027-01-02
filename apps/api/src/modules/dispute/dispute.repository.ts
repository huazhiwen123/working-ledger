// apps/api/src/modules/dispute/dispute.repository.ts —— 争议单与证据读写（仅本模块 import）
// 建单在调用方已开启的事务句柄上操作，保证与 recon_diff 响应更新同事务；
// 用 ON CONFLICT DO NOTHING RETURNING + 回读实现一 diff 一单幂等（PG 事务内不会因冲突中止）。
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { Prisma, type dispute } from "@prisma/client";
import type { DisputeStatus } from "@wl/shared";
import { PrismaService } from "../../common/prisma.service.js";
import {
  toDisputeDiffSummary,
  toDisputeRecord,
  toEvidenceRecord,
  type DisputeListRow,
  type DisputeRecord,
  type EscalatedDispute,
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

export interface CloseDisputeWrite {
  readonly tenantId: string;
  readonly disputeId: string;
  readonly closedBy: string;
  readonly closeRemark: string;
}

export interface ClosedDispute {
  readonly diffId: string;
  readonly closedAt: Date;
  readonly diffResolved: boolean;
}

export interface ListDisputesInput {
  readonly tenantId: string;
  readonly status?: DisputeStatus | undefined;
  readonly supplierId?: string | undefined;
  readonly diffId?: string | undefined;
  readonly period?: string | undefined;
  readonly page: number;
  readonly pageSize: number;
}

const DISPUTE_DIFF_INCLUDE = {
  diff: { select: { id: true, rule_code: true, amount_delta_cents: true, work_date: true, status: true } },
  _count: { select: { evidence: true } },
} as const;

type DisputeWithDiff = Prisma.disputeGetPayload<{ include: typeof DISPUTE_DIFF_INCLUDE }>;

function toListRow(row: DisputeWithDiff): DisputeListRow {
  return { record: toDisputeRecord(row), diff: toDisputeDiffSummary(row.diff), evidenceCount: row._count.evidence };
}

function disputeWhere(input: ListDisputesInput): Prisma.disputeWhereInput {
  const where: Prisma.disputeWhereInput = { tenant_id: input.tenantId };
  if (input.status !== undefined) where.status = input.status;
  if (input.supplierId !== undefined) where.supplier_id = input.supplierId;
  if (input.diffId !== undefined) where.diff_id = input.diffId;
  if (input.period !== undefined) where.diff = { period: input.period };
  return where;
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

  /** 列表：tenant + 可选 status/supplier/diffId/period 过滤，按创建时间倒序分页。 */
  async listDisputes(input: ListDisputesInput): Promise<{ total: number; items: DisputeListRow[] }> {
    const where = disputeWhere(input);
    return this.prisma.withTenant(async (tx) => {
      const total = await tx.dispute.count({ where });
      const rows = await tx.dispute.findMany({
        where,
        include: DISPUTE_DIFF_INCLUDE,
        orderBy: [{ created_at: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.pageSize,
        take: input.pageSize,
      });
      return { total, items: rows.map(toListRow) };
    });
  }

  /** 详情/签名 URL 可见性定位：tenant(+ 绑定 supplier) 不可见返回 null（调用方 404）。 */
  async findVisible(tenantId: string, disputeId: string, supplierId?: string): Promise<DisputeListRow | null> {
    const where: Prisma.disputeWhereInput = { tenant_id: tenantId, id: disputeId };
    if (supplierId !== undefined) where.supplier_id = supplierId;
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.dispute.findFirst({ where, include: DISPUTE_DIFF_INCLUDE });
      return row === null ? null : toListRow(row);
    });
  }

  /** 证据列表（时间升序；调用方仅经 toEvidenceView 输出）。 */
  async listEvidence(tenantId: string, disputeId: string): Promise<EvidenceRecord[]> {
    return this.prisma.withTenant(async (tx) => {
      const rows = await tx.dispute_evidence.findMany({
        where: { tenant_id: tenantId, dispute_id: disputeId },
        orderBy: [{ created_at: "asc" }, { id: "asc" }],
      });
      return rows.map(toEvidenceRecord);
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

  /** W6 超期扫描：跨租户定位有到期争议单的租户（SECURITY DEFINER 最小函数，仅返回 tenant_id）。 */
  async dueTenants(limit: number): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<Array<{ tenant_id: string }>>`
      SELECT tenant_id::text AS tenant_id FROM dispute_due_tenants(${limit}::int)`;
    return rows.map((row) => row.tenant_id);
  }

  /** W6 超期升级：本租户条件更新（仅 OPEN/EVIDENCE 且 escalate_at<=now()），幂等且显式写 updated_at。 */
  async escalateDueInTenant(tenantId: string): Promise<EscalatedDispute[]> {
    return this.prisma.withTenant(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; diff_id: string }>>`
        UPDATE "dispute"
        SET status = 'ESCALATED'::"DisputeStatus",
            escalated_at = now(),
            updated_at = now()
        WHERE "tenant_id" = ${tenantId}::uuid
          AND status IN ('OPEN'::"DisputeStatus", 'EVIDENCE'::"DisputeStatus")
          AND escalate_at IS NOT NULL
          AND escalate_at <= now()
        RETURNING id::text AS id, diff_id::text AS diff_id`;
      return rows.map((row) => ({ id: row.id, diffId: row.diff_id }));
    });
  }

  /** 同事务关闭 + 回写 diff：仅 OPEN/EVIDENCE/ESCALATED 可关；diff 仍为 DISPUTED 才回写 RESOLVED。 */
  async closeInTx(tx: Prisma.TransactionClient, input: CloseDisputeWrite): Promise<ClosedDispute> {
    const rows = await tx.$queryRaw<Array<{ diff_id: string; closed_at: Date }>>`
      UPDATE "dispute"
      SET status = 'CLOSED'::"DisputeStatus",
          closed_by = ${input.closedBy}::uuid,
          closed_at = now(),
          close_remark = ${input.closeRemark},
          updated_at = now()
      WHERE "tenant_id" = ${input.tenantId}::uuid
        AND "id" = ${input.disputeId}::uuid
        AND status IN ('OPEN'::"DisputeStatus", 'EVIDENCE'::"DisputeStatus", 'ESCALATED'::"DisputeStatus")
      RETURNING diff_id::text AS diff_id, closed_at`;
    const closed = rows[0];
    if (closed === undefined) throw new Error("DISPUTE_STATUS_CONFLICT");
    const diff = await tx.recon_diff.updateMany({
      where: { tenant_id: input.tenantId, id: closed.diff_id, status: "DISPUTED" },
      data: { status: "RESOLVED", resolved_by: input.closedBy, resolved_at: closed.closed_at },
    });
    return { diffId: closed.diff_id, closedAt: closed.closed_at, diffResolved: diff.count === 1 };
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
