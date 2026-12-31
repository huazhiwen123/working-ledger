// apps/api/src/modules/timesheet/timesheet.service.ts —— 业务唯一入口
import { Inject, Injectable } from "@nestjs/common";
import { AppError } from "@wl/shared";
import { assertOwned } from "../../common/ownership.guard.js";
import { currentContext } from "../../common/tenant-context.js";
import { TimesheetRepository } from "./timesheet.repository.js";
import { TIMESHEET_ERRORS } from "./errors.js";
import type { TimesheetView, UpdateTimesheetDto } from "./dto/timesheet.dto.js";

@Injectable()
export class TimesheetService {
  constructor(@Inject(TimesheetRepository) private readonly repo: TimesheetRepository) {}

  async get(id: string): Promise<TimesheetView> {
    return assertOwned((rid, tenantId) => this.repo.findById(rid, tenantId), id);
  }

  async update(id: string, dto: UpdateTimesheetDto): Promise<TimesheetView> {
    const { tenantId } = currentContext();
    await assertOwned((rid, tid) => this.repo.findById(rid, tid), id);
    const updated = await this.repo.updateHours(id, tenantId, dto.hoursHalfStep);
    if (!updated) throw new AppError(TIMESHEET_ERRORS.NOT_FOUND, 404);
    return this.get(id);
  }
}
