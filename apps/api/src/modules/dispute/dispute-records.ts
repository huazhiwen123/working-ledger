// apps/api/src/modules/dispute/dispute-records.ts —— 争议单领域记录与纯映射（不含 DB 访问）
import type { DisputeStatus } from "@wl/shared";

/** W6 步骤 2 默认 SLA（步骤 5 由 DISPUTE_SLA_HOURS 配置覆盖，1—720）。 */
export const DEFAULT_DISPUTE_SLA_HOURS = 72;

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
