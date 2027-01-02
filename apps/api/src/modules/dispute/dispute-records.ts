// apps/api/src/modules/dispute/dispute-records.ts —— 争议单领域记录与纯映射（不含 DB 访问）
import type { DiffStatus, DisputeStatus } from "@wl/shared";

/** 关闭争议结案说明上限（与 dispute.close_remark VARCHAR(500) 一致）。 */
export const MAX_CLOSE_REMARK_LENGTH = 500;

export interface DisputeRecord {
  id: string;
  tenantId: string;
  diffId: string;
  supplierId: string;
  status: DisputeStatus;
  evidenceRefs: string[];
  openedBy: string | null;
  reason: string | null;
  escalateAt: string | null;
  escalatedAt: string | null;
  closedBy: string | null;
  closedAt: string | null;
  closeRemark: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OpenDisputeInput {
  tenantId: string;
  diffId: string;
  supplierId: string;
  openedBy: string;
  reason: string | null;
  escalateAt: Date;
}

export type OpenDisputeTxInput = Omit<OpenDisputeInput, "escalateAt"> & { escalateAt?: Date };

/** 超期升级结果行（仅需 id/diffId 驱动审计与响应计数）。 */
export interface EscalatedDispute {
  id: string;
  diffId: string;
}

export interface EvidenceRecord {
  id: string;
  tenantId: string;
  disputeId: string;
  uploadedBy: string;
  objectKey: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
}

/** 对外证据视图：绝不暴露 object_key / 原文件名。 */
export interface EvidenceView {
  evidenceId: string;
  contentType: string;
  sizeBytes: number;
  createdAt: string;
}

export function toEvidenceRecord(row: {
  id: string;
  tenant_id: string;
  dispute_id: string;
  uploaded_by: string;
  object_key: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  created_at: Date;
}): EvidenceRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    disputeId: row.dispute_id,
    uploadedBy: row.uploaded_by,
    objectKey: row.object_key,
    contentType: row.content_type,
    sizeBytes: row.size_bytes,
    sha256: row.sha256.trim(),
    createdAt: row.created_at.toISOString(),
  };
}

export function toEvidenceView(record: EvidenceRecord): EvidenceView {
  return {
    evidenceId: record.id,
    contentType: record.contentType,
    sizeBytes: record.sizeBytes,
    createdAt: record.createdAt,
  };
}

/** Prisma 行 → 领域记录（null 时间统一 ISO 字符串或 null）。 */
export function toDisputeRecord(row: {
  id: string;
  tenant_id: string;
  diff_id: string;
  supplier_id: string;
  status: DisputeStatus;
  evidence_refs: string[] | null | undefined;
  opened_by: string | null;
  reason: string | null;
  escalate_at: Date | null;
  escalated_at: Date | null;
  closed_by: string | null;
  closed_at: Date | null;
  close_remark: string | null;
  created_at: Date;
  updated_at: Date;
}): DisputeRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    diffId: row.diff_id,
    supplierId: row.supplier_id,
    status: row.status,
    evidenceRefs: Array.isArray(row.evidence_refs) ? [...row.evidence_refs] : [],
    openedBy: row.opened_by,
    reason: row.reason,
    escalateAt: row.escalate_at === null ? null : row.escalate_at.toISOString(),
    escalatedAt: row.escalated_at === null ? null : row.escalated_at.toISOString(),
    closedBy: row.closed_by,
    closedAt: row.closed_at === null ? null : row.closed_at.toISOString(),
    closeRemark: row.close_remark,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/** 争议内嵌的 diff 摘要（W6 §4.6：ruleCode / amountDeltaCents / workDate / diffStatus）。 */
export interface DisputeDiffSummary {
  diffId: string;
  ruleCode: string;
  amountDeltaCents: number;
  workDate: string;
  diffStatus: DiffStatus;
}

/** 对外争议主体视图：不含 evidenceRefs（存储 key）与任何内部字段。 */
export interface DisputeView {
  disputeId: string;
  diffId: string;
  supplierId: string;
  status: DisputeStatus;
  reason: string | null;
  openedBy: string | null;
  escalateAt: string | null;
  escalatedAt: string | null;
  closedBy: string | null;
  closedAt: string | null;
  closeRemark: string | null;
  evidenceCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DisputeListItem extends DisputeView {
  diff: DisputeDiffSummary;
}

/** Repository 列表/详情行：争议记录 + diff 摘要 + 证据条数。 */
export interface DisputeListRow {
  record: DisputeRecord;
  diff: DisputeDiffSummary;
  evidenceCount: number;
}

export interface DisputeDiffSummaryRow {
  id: string;
  rule_code: string;
  amount_delta_cents: bigint;
  work_date: Date;
  status: DiffStatus;
}

export function toDisputeView(record: DisputeRecord, evidenceCount: number): DisputeView {
  return {
    disputeId: record.id,
    diffId: record.diffId,
    supplierId: record.supplierId,
    status: record.status,
    reason: record.reason,
    openedBy: record.openedBy,
    escalateAt: record.escalateAt,
    escalatedAt: record.escalatedAt,
    closedBy: record.closedBy,
    closedAt: record.closedAt,
    closeRemark: record.closeRemark,
    evidenceCount,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function toDisputeDiffSummary(row: DisputeDiffSummaryRow): DisputeDiffSummary {
  return {
    diffId: row.id,
    ruleCode: row.rule_code,
    amountDeltaCents: Number(row.amount_delta_cents),
    workDate: row.work_date.toISOString().slice(0, 10),
    diffStatus: row.status,
  };
}

export function toDisputeListItem(row: DisputeListRow): DisputeListItem {
  return { ...toDisputeView(row.record, row.evidenceCount), diff: row.diff };
}
