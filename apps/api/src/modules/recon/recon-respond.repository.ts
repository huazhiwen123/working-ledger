// apps/api/src/modules/recon/recon-respond.repository.ts —— W5 差异响应写入（R3：只本模块 import）
// 状态条件更新 WHERE status='OPEN'（乐观并发）：0 行由服务层重读映射 409；批量单事务，行数不符整体回滚。
import { Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../../common/prisma.service.js";
import {
  toRespondTarget,
  type RespondBatchUpdate,
  type RespondDiffTarget,
  type RespondDiffUpdate,
  type RespondUpdated,
} from "./recon-records.js";

class BatchConflictError extends Error {}

@Injectable()
export class ReconRespondRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** 按 id 批量取目标（含 run 状态）；tenant 过滤 + RLS 双重隔离。 */
  async findDiffTargets(ids: readonly string[], tenantId: string): Promise<RespondDiffTarget[]> {
    return this.prisma.withTenant(async (tx) => {
      const rows = await tx.recon_diff.findMany({
        where: { tenant_id: tenantId, id: { in: [...ids] } },
        select: {
          id: true, supplier_id: true, run_id: true, period: true,
          worker_id: true, work_date: true, rule_code: true, status: true,
          run: { select: { status: true } },
        },
      });
      return rows.map(toRespondTarget);
    });
  }

  /** 单条响应：仅当仍为 OPEN 时更新；DISPUTE 在同事务执行建单回调；返回 null 表示并发下已被响应/状态已变。 */
  async respondDiff(
    input: RespondDiffUpdate,
    onDisputed?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<RespondUpdated | null> {
    return this.prisma.withTenant(async (tx) => {
      const res = await tx.recon_diff.updateMany({
        where: { tenant_id: input.tenantId, supplier_id: input.supplierId, id: input.diffId, status: "OPEN" },
        data: {
          status: input.status,
          responded_by: input.userId,
          responded_at: new Date(),
          respond_remark: input.remark,
        },
      });
      if (res.count !== 1) return null;
      // W6 D1：同事务建争议单；回调失败则整个 withTenant 回滚，diff 不会停留在 DISPUTED 而无单
      if (input.status === "DISPUTED" && onDisputed !== undefined) await onDisputed(tx);
      const row = await tx.recon_diff.findFirst({
        where: { tenant_id: input.tenantId, id: input.diffId },
        select: { status: true, responded_at: true, respond_remark: true },
      });
      if (row === null || row.responded_at === null) return null;
      return { status: row.status, respondedAt: row.responded_at.toISOString(), respondRemark: row.respond_remark };
    });
  }

  /** 批量确认：单事务条件更新；命中行数 ≠ 请求数时抛错回滚整批，返回 null 由服务层映射 409。 */
  async respondBatch(input: RespondBatchUpdate): Promise<number | null> {
    try {
      return await this.prisma.withTenant(async (tx) => {
        const res = await tx.recon_diff.updateMany({
          where: {
            tenant_id: input.tenantId,
            supplier_id: input.supplierId,
            status: "OPEN",
            id: { in: [...input.diffIds] },
          },
          data: {
            status: "ACCEPTED",
            responded_by: input.userId,
            responded_at: new Date(),
            respond_remark: input.remark,
          },
        });
        if (res.count !== input.diffIds.length) throw new BatchConflictError("BATCH_CONFLICT");
        return res.count;
      });
    } catch (e) {
      if (e instanceof BatchConflictError) return null;
      throw e;
    }
  }
}
