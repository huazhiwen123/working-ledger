// apps/api/src/modules/recon/recon-respond.service.ts —— W5 差异响应编排（D3/D4/D6）：OPEN → ACCEPTED | DISPUTED
// 仅本供应商最新 SUCCEEDED run 的 OPEN 差异可响应；跨供应商/跨租户 404 + CROSS_TENANT_WRITE；
// 批量仅 ACCEPT，≤100 条、整体事务、部分失败整批回滚。
import { Inject, Injectable, Logger } from "@nestjs/common";
import { AppError } from "@wl/shared";
import { SECURITY_ACTIONS, SecurityEventService } from "../../common/security-event.js";
import { currentContext } from "../../common/tenant-context.js";
import { DisputeService } from "../dispute/dispute.service.js";
import { ReconRespondRepository } from "./recon-respond.repository.js";
import type { RespondDiffTarget } from "./recon-records.js";
import type {
  ReconRespondBatchDto,
  ReconRespondBatchResult,
  ReconRespondDto,
  ReconRespondFailure,
  ReconRespondResult,
} from "./dto/recon.dto.js";

interface DecidedResponse {
  status: "ACCEPTED" | "DISPUTED";
  remark: string | null;
}

@Injectable()
export class ReconRespondService {
  private readonly logger = new Logger(ReconRespondService.name);

  constructor(
    @Inject(ReconRespondRepository) private readonly repo: ReconRespondRepository,
    @Inject(SecurityEventService) private readonly security: SecurityEventService,
    @Inject(DisputeService) private readonly disputes: DisputeService,
  ) {}

  /** 单条响应：ACCEPT / DISPUTE（DISPUTE 必填备注，同事务建争议单）。 */
  async respond(diffId: string, dto: ReconRespondDto, supplierId: string): Promise<ReconRespondResult> {
    const { tenantId, userId } = currentContext();
    const decided = this.decide(dto.action, dto.remark);
    await this.loadTarget(diffId, supplierId, dto.action);
    const updated = await this.repo.respondDiff(
      { diffId, tenantId, supplierId, userId, status: decided.status, remark: decided.remark },
      decided.status === "DISPUTED"
        ? async (tx) => {
            await this.disputes.openForDiffInTx(tx, {
              tenantId, diffId, supplierId, openedBy: userId, reason: decided.remark,
            });
          }
        : undefined,
    );
    if (updated === null) return this.rejectAfterRace(diffId, supplierId, dto.action);
    return {
      diffId,
      status: decided.status,
      respondedAt: updated.respondedAt,
      respondRemark: updated.respondRemark,
    };
  }

  /** 批量确认（仅 ACCEPT）：先整体校验（全存在/全自有/全最新 SUCCEEDED/全 OPEN），再单事务更新。 */
  async respondBatch(dto: ReconRespondBatchDto, supplierId: string): Promise<ReconRespondBatchResult> {
    const { tenantId, userId } = currentContext();
    const diffIds = [...new Set(dto.diffIds)];
    if (diffIds.length !== dto.diffIds.length) {
      throw new AppError("VALIDATION_FAILED", 422, { reason: "DUPLICATE_DIFF_IDS", message: "diffIds 不得重复" });
    }
    const targets = await this.repo.findDiffTargets(diffIds, tenantId);
    const byId = new Map(targets.map((t) => [t.id, t]));
    const foreign = diffIds.filter((id) => {
      const t = byId.get(id);
      return t === undefined || t.supplierId !== supplierId;
    });
    for (const id of foreign) await this.recordCrossTenantWrite(id, "ACCEPT");
    if (foreign.length > 0) throw new AppError("RESOURCE_NOT_FOUND", 404);

    this.assertLatestRuns(targets);
    const nonOpen: ReconRespondFailure[] = targets
      .filter((t) => t.status !== "OPEN")
      .map((t) => ({ diffId: t.id, status: t.status }));
    if (nonOpen.length > 0) {
      throw new AppError("STATE_TRANSITION_ILLEGAL", 409, { reason: "DIFF_NOT_OPEN", failed: nonOpen });
    }
    const accepted = await this.repo.respondBatch({
      diffIds, tenantId, supplierId, userId, remark: dto.remark ?? null,
    });
    if (accepted === null) {
      throw new AppError("STATE_TRANSITION_ILLEGAL", 409, { reason: "DIFF_NOT_OPEN", failed: [] });
    }
    return { accepted, failed: [] };
  }

  private decide(action: "ACCEPT" | "DISPUTE", rawRemark: string | undefined): DecidedResponse {
    const remark = rawRemark?.trim() ?? "";
    if (action === "DISPUTE" && remark === "") {
      throw new AppError("VALIDATION_FAILED", 422, { reason: "REMARK_REQUIRED", message: "发起争议须填写理由" });
    }
    return {
      status: action === "ACCEPT" ? "ACCEPTED" : "DISPUTED",
      remark: remark === "" ? null : remark,
    };
  }

  private async loadTarget(diffId: string, supplierId: string, action: string): Promise<RespondDiffTarget> {
    const { tenantId } = currentContext();
    const target = (await this.repo.findDiffTargets([diffId], tenantId))[0];
    if (target === undefined || target.supplierId !== supplierId) {
      await this.recordCrossTenantWrite(diffId, action);
      throw new AppError("RESOURCE_NOT_FOUND", 404);
    }
    if (target.runStatus !== "SUCCEEDED") throw new AppError("RESOURCE_NOT_FOUND", 404);
    if (target.status !== "OPEN") {
      throw new AppError("STATE_TRANSITION_ILLEGAL", 409, { reason: "DIFF_NOT_OPEN", status: target.status });
    }
    return target;
  }

  private async rejectAfterRace(diffId: string, supplierId: string, action: string): Promise<never> {
    const target = await this.loadTargetOrThrow(diffId, supplierId, action);
    throw new AppError("STATE_TRANSITION_ILLEGAL", 409, { reason: "DIFF_NOT_OPEN", status: target.status });
  }

  private async loadTargetOrThrow(diffId: string, supplierId: string, action: string): Promise<RespondDiffTarget> {
    const { tenantId } = currentContext();
    const target = (await this.repo.findDiffTargets([diffId], tenantId))[0];
    if (target === undefined || target.supplierId !== supplierId) {
      await this.recordCrossTenantWrite(diffId, action);
      throw new AppError("RESOURCE_NOT_FOUND", 404);
    }
    if (target.runStatus !== "SUCCEEDED") throw new AppError("RESOURCE_NOT_FOUND", 404);
    return target;
  }

  private assertLatestRuns(targets: readonly RespondDiffTarget[]): void {
    if (targets.some((t) => t.runStatus !== "SUCCEEDED")) throw new AppError("RESOURCE_NOT_FOUND", 404);
  }

  private async recordCrossTenantWrite(diffId: string, action: string): Promise<void> {
    try {
      await this.security.record({
        action: SECURITY_ACTIONS.CROSS_TENANT_WRITE,
        resourceType: "recon_diff",
        resourceId: diffId,
        payload: { diffId, action },
      });
    } catch (e) {
      this.logger.error(`SECURITY_EVENT_WRITE_FAILED action=CROSS_TENANT_WRITE resource=${diffId}`, e as Error);
    }
  }
}
