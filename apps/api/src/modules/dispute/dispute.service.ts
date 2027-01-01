// apps/api/src/modules/dispute/dispute.service.ts —— 跨模块唯一入口（AGENTS 0-6：只暴露 service 方法）
// 建单由 recon-respond 在同事务中调用；举证由本服务编排校验/对象存储/事务落库。
import { Inject, Injectable } from "@nestjs/common";
import { AppError, DisputeStatus } from "@wl/shared";
import type { Prisma } from "@prisma/client";
import { STORAGE_PORT, type StoragePort } from "../../adapters/storage/storage.port.js";
import { assertNoPii } from "../../common/audit.interceptor.js";
import { PrismaService } from "../../common/prisma.service.js";
import { SecurityEventService } from "../../common/security-event.js";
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
  DEFAULT_DISPUTE_SLA_HOURS,
  toEvidenceView,
  type DisputeRecord,
  type EvidenceRecord,
  type OpenDisputeTxInput,
} from "./dispute-records.js";
import type { UploadEvidenceResult } from "./dto/dispute.dto.js";

export interface UploadEvidenceInput {
  readonly disputeId: string;
  readonly supplierId: string;
  readonly buffer: Buffer;
  readonly contentType: string;
  readonly remark?: string | undefined;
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
  ) {}

  /** 在调用方事务内按 (tenant_id, diff_id) 幂等建单，默认 escalate_at = now + 72h。 */
  async openForDiffInTx(tx: Prisma.TransactionClient, input: OpenDisputeTxInput): Promise<DisputeRecord> {
    const escalateAt = input.escalateAt ?? new Date(Date.now() + DEFAULT_DISPUTE_SLA_HOURS * 3_600_000);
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
