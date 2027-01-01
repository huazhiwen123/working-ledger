// apps/api/src/modules/timesheet/entry/entry.repository.ts —— 逐日申报仓储（W5 D5-A）
// 一切读写经 PrismaService.withTenant（事务级 app.tenant_id + RLS 第二道兜底）；与 W3 导入同一套工人/条目口径。
import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../../common/prisma.service.js";
import type { WorkerRef } from "../import/worker-resolve.js";

export interface NewWorkerInput {
  tenantId: string;
  supplierId: string;
  piiIndex: string;
  nameMasked: string;
  idLast4: string;
}

export interface NewItemInput {
  tenantId: string;
  workerId: string;
  supplierId: string;
  period: string;
  workDate: string;
  hoursHalfStep: number;
  rateCents: number;
  amountCents: number;
  createdBy: string;
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

@Injectable()
export class EntryRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async supplierExists(supplierId: string, tenantId: string): Promise<boolean> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.supplier.findFirst({
        where: { id: supplierId, tenant_id: tenantId },
        select: { id: true },
      });
      return row !== null;
    });
  }

  async listWorkers(supplierId: string, tenantId: string): Promise<WorkerRef[]> {
    return this.prisma.withTenant((tx) =>
      tx.worker.findMany({
        where: { tenant_id: tenantId, supplier_id: supplierId },
        select: { id: true, pii_index: true, name_masked: true, id_last4: true },
      }),
    );
  }

  /** 新工人建档；并发同盲索引撞 @@unique([tenant_id, supplier_id, pii_index]) 时回读既有行。 */
  async createWorker(input: NewWorkerInput): Promise<string> {
    try {
      return await this.prisma.withTenant(async (tx) => {
        const worker = await tx.worker.create({
          data: {
            tenant_id: input.tenantId,
            supplier_id: input.supplierId,
            pii_index: input.piiIndex,
            name_masked: input.nameMasked,
            id_last4: input.idLast4,
          },
          select: { id: true },
        });
        return worker.id;
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      return this.findWorkerByPii(input.piiIndex, input.supplierId, input.tenantId) as Promise<string>;
    }
  }

  async findWorkerByPii(piiIndex: string, supplierId: string, tenantId: string): Promise<string | null> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.worker.findFirst({
        where: { tenant_id: tenantId, supplier_id: supplierId, pii_index: piiIndex },
        select: { id: true },
      });
      return row?.id ?? null;
    });
  }

  /** 同 (worker, work_date) 重复检测（D5 幂等口径）；amount_cents 取回供 DUPLICATE_ENTRY 返回。 */
  async findItemByWorkerDate(
    tenantId: string,
    workerId: string,
    workDate: string,
  ): Promise<{ id: string; amountCents: number } | null> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.timesheet_item.findFirst({
        where: {
          tenant_id: tenantId,
          worker_id: workerId,
          work_date: new Date(`${workDate}T00:00:00.000Z`),
        },
        select: { id: true, amount_cents: true },
      });
      return row === null ? null : { id: row.id, amountCents: Number(row.amount_cents) };
    });
  }

  /** 人工来源条目：source_import_id 保持 NULL（W3 导入必填批次 id，NULL 即人工，语义成立）。 */
  async createItem(input: NewItemInput): Promise<string> {
    return this.prisma.withTenant(async (tx) => {
      const item = await tx.timesheet_item.create({
        data: {
          tenant_id: input.tenantId,
          worker_id: input.workerId,
          supplier_id: input.supplierId,
          period: input.period,
          work_date: new Date(`${input.workDate}T00:00:00.000Z`),
          hours_half_step: input.hoursHalfStep,
          rate_cents: BigInt(input.rateCents),
          amount_cents: BigInt(input.amountCents),
          source_import_id: null,
        },
        select: { id: true },
      });
      return item.id;
    });
  }
}
