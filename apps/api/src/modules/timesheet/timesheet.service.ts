// apps/api/src/modules/timesheet/timesheet.service.ts —— 业务唯一入口
import { Inject, Injectable, Logger } from "@nestjs/common";
import { AppError } from "@wl/shared";
import { assertOwned } from "../../common/ownership.guard.js";
import { SECURITY_ACTIONS, SecurityEventService } from "../../common/security-event.js";
import { currentContext } from "../../common/tenant-context.js";
import { TimesheetRepository } from "./timesheet.repository.js";
import { TIMESHEET_ERRORS } from "./errors.js";
import type { TimesheetView, UpdateTimesheetDto } from "./dto/timesheet.dto.js";

@Injectable()
export class TimesheetService {
  private readonly logger = new Logger(TimesheetService.name);

  constructor(
    @Inject(TimesheetRepository) private readonly repo: TimesheetRepository,
    @Inject(SecurityEventService) private readonly security: SecurityEventService,
  ) {}

  async get(id: string): Promise<TimesheetView> {
    return assertOwned((rid, tenantId) => this.repo.findById(rid, tenantId), id);
  }

  async update(id: string, dto: UpdateTimesheetDto): Promise<TimesheetView> {
    const { tenantId } = currentContext();
    const existing = await this.repo.findById(id, tenantId);
    if (!existing) {
      // L5：跨租户写尝试留安全事件（写入当前租户审计链，actor 为发起人），响应仍统一 404
      await this.recordCrossTenantWrite(id, dto);
      throw new AppError(TIMESHEET_ERRORS.NOT_FOUND, 404);
    }
    const updated = await this.repo.updateHours(id, tenantId, dto.hoursHalfStep);
    if (!updated) throw new AppError(TIMESHEET_ERRORS.NOT_FOUND, 404);
    return this.get(id);
  }

  private async recordCrossTenantWrite(id: string, dto: UpdateTimesheetDto): Promise<void> {
    try {
      await this.security.record({
        action: SECURITY_ACTIONS.CROSS_TENANT_WRITE,
        resourceType: "timesheet_item",
        resourceId: id,
        payload: dto,
      });
    } catch (e) {
      // 安全事件写入失败不掩盖 404，但必须留服务端日志
      this.logger.error(`SECURITY_EVENT_WRITE_FAILED action=CROSS_TENANT_WRITE resource=${id}`, e as Error);
    }
  }
}
