// apps/api/src/modules/dispute/dispute.service.ts —— 跨模块唯一入口（AGENTS 0-6：只暴露 service 方法）
// 建单由 recon-respond 在同事务中调用；举证由本服务编排校验/对象存储/事务落库；查询与签名 URL 只读并留痕。
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { AppError, DisputeStatus } from "@wl/shared";
import type { Prisma } from "@prisma/client";
import {
  DEFAULT_SIGNED_URL_TTL_SECONDS,
  STORAGE_PORT,
  type StoragePort,
} from "../../adapters/storage/storage.port.js";
import { assertNoPii } from "../../common/audit.interceptor.js";
import { DISPUTE_CONFIG, type DisputeRuntimeConfig } from "../../common/config.js";
import { PrismaService } from "../../common/prisma.service.js";
import { EXPORT_ACTIONS, SecurityEventService } from "../../common/security-event.js";
import { currentContext } from "../../common/tenant-context.js";
import {
  evidenceObjectKey,
  MAX_EVIDENCE_REMARK_LENGTH,
  sha256Hex,
  validateEvidenceUpload,
  type ValidatedEvidence,
} from "./dispute-evidence.js";
import { assertDisputeFlow } from "./dispute-flow.js";
import { DisputeRepository } from "./dispute.repository.js";
import {
  MAX_CLOSE_REMARK_LENGTH,
  toDisputeListItem,
  toDisputeView,
  toEvidenceView,
  type DisputeRecord,
  type EvidenceRecord,
  type OpenDisputeTxInput,
} from "./dispute-records.js";
import type {
  CloseDisputeResult,
  DisputeDetailResult,
  DisputeListResult,
  EvidenceUrlResult,
  ResolvedDisputeListQuery,
  UploadEvidenceResult,
} from "./dto/dispute.dto.js";

export interface UploadEvidenceInput {
  readonly disputeId: string;
  readonly supplierId: string;
  readonly buffer: Buffer;
  readonly contentType: string;
  readonly remark?: string | undefined;
}

export interface CloseDisputeInput {
  readonly disputeId: string;
  readonly closeRemark: string | undefined;
}

interface PersistEvidenceInput {
  readonly tenantId: string;
  readonly userId: string;
  readonly dispute: DisputeRecord;
  readonly key: string;
  readonly buffer: Buffer;
  readonly valid: ValidatedEvidence;
}

@Injectable()
export class DisputeService {
  constructor(
    @Inject(DisputeRepository) private readonly repo: DisputeRepository,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(SecurityEventService) private readonly security: SecurityEventService,
    @Inject(DISPUTE_CONFIG) private readonly config: DisputeRuntimeConfig,
  ) {}

  /** 在调用方事务内按 (tenant_id, diff_id) 幂等建单；escalate_at 默认 = now + DISPUTE_SLA_HOURS。 */
  async openForDiffInTx(tx: Prisma.TransactionClient, input: OpenDisputeTxInput): Promise<DisputeRecord> {
    const escalateAt = input.escalateAt ?? new Date(Date.now() + this.config.slaHours * 3_600_000);
    return this.repo.openForDiff(tx, { ...input, escalateAt });
  }

  /** 供应商上传证据：OPEN→EVIDENCE / EVIDENCE 追加自环；同 sha256 幂等；ESCALATED/CLOSED 409。 */
  async uploadEvidence(input: UploadEvidenceInput): Promise<UploadEvidenceResult> {
    assertNoPii({ remark: input.remark ?? "" });
    if ((input.remark?.length ?? 0) > MAX_EVIDENCE_REMARK_LENGTH) {
      throw new AppError("VALIDATION_FAILED", 422, { reason: "REMARK_TOO_LONG", message: "备注不得超过 200 字" });
    }
    const { tenantId, userId } = currentContext();
    const dispute = await this.repo.findForSupplier(tenantId, input.disputeId, input.supplierId);
    if (dispute === null) {
      await this.recordCrossTenantWrite(input.disputeId, userId);
      throw new AppError("RESOURCE_NOT_FOUND", 404);
    }
    assertDisputeFlow(dispute.status, DisputeStatus.EVIDENCE);

    const [count, existing] = await Promise.all([
      this.repo.countEvidence(tenantId, input.disputeId),
      this.repo.findEvidenceBySha(tenantId, input.disputeId, sha256Hex(input.buffer)),
    ]);
    const valid = validateEvidenceUpload({
      buffer: input.buffer,
      contentType: input.contentType,
      existingCount: count,
      duplicateSha: existing !== null,
    });
    if (existing !== null) {
      return {
        disputeId: input.disputeId,
        status: dispute.status,
        evidence: toEvidenceView(existing),
        evidenceCount: count,
      };
    }
    const key = evidenceObjectKey(tenantId, input.disputeId, valid.sha256, valid.extension);
    const record = await this.persistEvidence({ tenantId, userId, dispute, key, buffer: input.buffer, valid });
    return {
      disputeId: input.disputeId,
      status: DisputeStatus.EVIDENCE,
      evidence: toEvidenceView(record),
      evidenceCount: count + 1,
    };
  }

  /** 列表：分页 + status/period/diffId/supplierId 过滤；supplier 会话的 supplierId 由控制器绑定收紧。 */
  async listDisputes(query: ResolvedDisputeListQuery): Promise<DisputeListResult> {
    const { tenantId } = currentContext();
    const { total, items } = await this.repo.listDisputes({ ...query, tenantId });
    return { total, page: query.page, pageSize: query.pageSize, items: items.map(toDisputeListItem) };
  }

  /** 详情：争议主体 + diff 摘要 + 证据视图（无 objectKey）；他商/他租/不存在一律 404。 */
  async getDisputeDetail(disputeId: string, supplierId?: string): Promise<DisputeDetailResult> {
    const { tenantId } = currentContext();
    const row = await this.repo.findVisible(tenantId, disputeId, supplierId);
    if (row === null) throw new AppError("RESOURCE_NOT_FOUND", 404);
    const evidence = await this.repo.listEvidence(tenantId, disputeId);
    return {
      dispute: toDisputeView(row.record, row.evidenceCount),
      diff: row.diff,
      evidence: evidence.map(toEvidenceView),
    };
  }

  /** 证据签名 URL：TTL 600s；每次签发写 EXPORT:* 审计（payload 仅 disputeId/evidenceId，fail-closed）。 */
  async issueEvidenceUrl(disputeId: string, evidenceId: string, supplierId?: string): Promise<EvidenceUrlResult> {
    const { tenantId } = currentContext();
    const row = await this.repo.findVisible(tenantId, disputeId, supplierId);
    if (row === null) throw new AppError("RESOURCE_NOT_FOUND", 404);
    const evidence = await this.repo.findEvidence(tenantId, disputeId, evidenceId);
    if (evidence === null) throw new AppError("RESOURCE_NOT_FOUND", 404);
    const signed = await this.storage.getSignedUrl({
      key: evidence.objectKey,
      ttlSeconds: DEFAULT_SIGNED_URL_TTL_SECONDS,
    });
    await this.recordExport(randomUUID(), { disputeId, evidenceId });
    return { url: signed.url, expiresAt: signed.expiresAt.toISOString() };
  }

  /** 工厂关闭争议（D5）：同事务 CLOSED + diff RESOLVED 回写；CLOSED 再关 409；不改金额。 */
  async closeDispute(input: CloseDisputeInput): Promise<CloseDisputeResult> {
    const closeRemark = this.normalizeCloseRemark(input.closeRemark);
    const { tenantId, userId } = currentContext();
    const row = await this.repo.findVisible(tenantId, input.disputeId);
    if (row === null) {
      await this.recordCrossTenantWrite(input.disputeId, userId);
      throw new AppError("RESOURCE_NOT_FOUND", 404);
    }
    assertDisputeFlow(row.record.status, DisputeStatus.CLOSED);
    try {
      const closed = await this.prisma.withTenant((tx) => this.repo.closeInTx(tx, {
        tenantId, disputeId: input.disputeId, closedBy: userId, closeRemark,
      }));
      return {
        disputeId: input.disputeId,
        status: "CLOSED",
        diffId: closed.diffId,
        diffResolved: closed.diffResolved,
        closedAt: closed.closedAt.toISOString(),
      };
    } catch (e) {
      if (e instanceof Error && e.message === "DISPUTE_STATUS_CONFLICT") {
        await this.rejectCloseAfterRace(input.disputeId, userId);
      }
      throw e;
    }
  }

  private normalizeCloseRemark(raw: string | undefined): string {
    assertNoPii({ closeRemark: raw ?? "" });
    const remark = (raw ?? "").trim();
    if (remark === "") {
      throw new AppError("VALIDATION_FAILED", 422, { reason: "CLOSE_REMARK_REQUIRED", message: "关闭争议须填写结案说明" });
    }
    if (remark.length > MAX_CLOSE_REMARK_LENGTH) {
      throw new AppError("VALIDATION_FAILED", 422, { reason: "REMARK_TOO_LONG", message: "结案说明不得超过 500 字" });
    }
    return remark;
  }

  private async rejectCloseAfterRace(disputeId: string, userId: string): Promise<never> {
    const { tenantId } = currentContext();
    const current = await this.repo.findVisible(tenantId, disputeId);
    if (current === null) {
      await this.recordCrossTenantWrite(disputeId, userId);
      throw new AppError("RESOURCE_NOT_FOUND", 404);
    }
    assertDisputeFlow(current.record.status, DisputeStatus.CLOSED);
    throw new AppError("STATE_TRANSITION_ILLEGAL", 409, {
      reason: "DISPUTE_TRANSITION_ILLEGAL",
      from: current.record.status,
      to: DisputeStatus.CLOSED,
    });
  }

  private async persistEvidence(input: PersistEvidenceInput): Promise<EvidenceRecord> {
    const { tenantId, userId, dispute, key, buffer, valid } = input;
    await this.storage.putPrivate({ key, buffer, contentType: valid.contentType });
    try {
      return await this.prisma.withTenant((tx) =>
        this.repo.appendEvidenceInTx(tx, {
          tenantId,
          disputeId: dispute.id,
          uploadedBy: userId,
          objectKey: key,
          contentType: valid.contentType,
          sizeBytes: buffer.length,
          sha256: valid.sha256,
        }),
      );
    } catch (err) {
      try {
        await this.storage.delete({ key });
      } catch {
        // 补偿失败只记服务端日志，不掩盖主业务错误
      }
      if (err instanceof Error && err.message === "DISPUTE_STATUS_CONFLICT") {
        throw new AppError("STATE_TRANSITION_ILLEGAL", 409, {
          reason: "DISPUTE_TRANSITION_ILLEGAL",
          from: dispute.status,
          to: DisputeStatus.EVIDENCE,
        });
      }
      throw err;
    }
  }

  /** 签名 URL 签发留痕（D7）：resource_id=exportId；写入失败直接抛出（fail-closed，不留无痕 URL）。 */
  private async recordExport(exportId: string, payload: { disputeId: string; evidenceId: string }): Promise<void> {
    await this.security.record({
      action: EXPORT_ACTIONS.DISPUTE_EVIDENCE_URL,
      resourceType: "DisputeController",
      resourceId: exportId,
      payload,
    });
  }

  private async recordCrossTenantWrite(disputeId: string, userId: string): Promise<void> {
    try {
      await this.security.record({
        action: "CROSS_TENANT_WRITE",
        resourceType: "dispute",
        resourceId: disputeId,
        payload: { disputeId, actor: userId },
      });
    } catch {
      // 审计失败不掩盖原始 404（与 W4/W5 防探测口径一致）
    }
  }
}
