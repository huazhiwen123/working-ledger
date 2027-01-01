// apps/api/src/modules/timesheet/entry/entry.service.ts —— 逐日申报编排（W5 D5-A，唯一业务入口）
// 口径见 docs/W5供应商账号与差异响应设计方案.md §4.2：复用 W3 归一化/盲索引/金额口径；
// 同 (worker, work_date) 重复 → 200 DUPLICATE_ENTRY 返回既有行（业务结果，非错误）。
import { Inject, Injectable } from "@nestjs/common";
import { AppError, fail, ok, type Result } from "@wl/shared";
import { currentContext } from "../../../common/tenant-context.js";
import { maskName } from "../../../common/pii.js";
import { calcAmountCents, normalizeDate } from "../import/normalize.js";
import { computeWorkerKey } from "../import/row-rules.js";
import { planWorkerAssignment, type WorkerResolvableRow } from "../import/worker-resolve.js";
import { EntryRepository } from "./entry.repository.js";
import type { EntryCreatedResult, EntryDuplicateDetail, TimesheetEntryCreateDto } from "./dto/entry.dto.js";

function invalid(reason: string, message: string): AppError {
  return new AppError("VALIDATION_FAILED", 422, { reason, message });
}

@Injectable()
export class EntryService {
  constructor(@Inject(EntryRepository) private readonly repo: EntryRepository) {}

  /** 单条逐日申报：校验 → 工人匹配/建档 → 幂等检测 → 落库（人工来源 source_import_id=NULL）。 */
  async create(dto: TimesheetEntryCreateDto, supplierId: string): Promise<Result<EntryCreatedResult>> {
    const { tenantId, userId } = currentContext();
    if (!(await this.repo.supplierExists(supplierId, tenantId))) {
      throw new AppError("RESOURCE_NOT_FOUND", 404);
    }

    const date = normalizeDate(dto.workDate, Number(dto.workDate.slice(0, 4)));
    if (!date.ok || date.date !== dto.workDate) {
      throw invalid("DATE_INVALID", "工作日期不是有效日历日");
    }
    const period = dto.workDate.slice(0, 7);

    // 契约只收 idLast4（L8：请求体禁证件原文；盲索引本就只用后四位 + 姓名首字）
    const idLast4 = dto.worker.idLast4 ?? null;

    const planned = await this.resolveWorker(tenantId, supplierId, dto.worker.name, idLast4);
    const amountCents = calcAmountCents(dto.rateCents, dto.hoursHalfStep);

    const existing = await this.repo.findItemByWorkerDate(tenantId, planned.workerId, dto.workDate);
    if (existing !== null) {
      const detail: EntryDuplicateDetail = {
        itemId: existing.id,
        workerId: planned.workerId,
        amountCents: existing.amountCents,
        workDate: dto.workDate,
        duplicate: true,
      };
      return fail<EntryCreatedResult>("DUPLICATE_ENTRY", detail);
    }

    const itemId = await this.repo.createItem({
      tenantId,
      workerId: planned.workerId,
      supplierId,
      period,
      workDate: dto.workDate,
      hoursHalfStep: dto.hoursHalfStep,
      rateCents: dto.rateCents,
      amountCents,
      createdBy: userId,
    });
    return ok({ itemId, workerId: planned.workerId, amountCents, workDate: dto.workDate, period, duplicate: false });
  }

  /** 工人匹配：有身份证按盲索引（未命中自动建档）；无身份证按姓名掩码唯一命中，未命中/歧义 422。 */
  private async resolveWorker(
    tenantId: string,
    supplierId: string,
    name: string,
    idLast4: string | null,
  ): Promise<{ workerId: string }> {
    const workerKey = computeWorkerKey({ supplierId, name, idLast4 });
    const row: WorkerResolvableRow = { row: 1, workerKey, idLast4 };
    const workers = await this.repo.listWorkers(supplierId, tenantId);
    const plan = planWorkerAssignment([row], workers, {});
    const rowError = plan.errors[0];
    if (rowError !== undefined) {
      throw invalid(rowError.code, rowError.message);
    }
    const planned = plan.rows[0];
    if (planned === undefined) throw new Error("ENTRY_WORKER_PLAN_EMPTY");
    if (planned.workerId !== null) return { workerId: planned.workerId };
    // 无身份证姓名未命中已在上面的 WORKER_UNRESOLVED 拦截；此处必为盲索引未命中 → 自动建档
    const workerId = await this.repo.createWorker({
      tenantId,
      supplierId,
      piiIndex: planned.piiIndex as string,
      nameMasked: maskName(name),
      idLast4: idLast4 ?? "",
    });
    return { workerId };
  }
}
