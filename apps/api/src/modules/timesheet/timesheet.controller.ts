// apps/api/src/modules/timesheet/timesheet.controller.ts —— 控制器每个方法 ≤3 行（P4）
import { Body, Controller, Get, Inject, Param, Patch } from "@nestjs/common";
import { ok, PermCode } from "@wl/shared";
import { Perm } from "../../common/rbac.guard.js";
import { TimesheetService } from "./timesheet.service.js";
import { TimesheetIdDto, UpdateTimesheetDto } from "./dto/timesheet.dto.js";

@Controller("v1/timesheet")
export class TimesheetController {
  constructor(@Inject(TimesheetService) private readonly service: TimesheetService) {}

  @Get(":id")
  @Perm(PermCode.TIMESHEET_READ)
  async get(@Param() param: unknown) {
    return ok(await this.service.get(TimesheetIdDto.parse(param).id));
  }

  @Patch(":id")
  @Perm(PermCode.TIMESHEET_WRITE)
  async update(@Param() param: unknown, @Body() body: unknown) {
    return ok(await this.service.update(TimesheetIdDto.parse(param).id, UpdateTimesheetDto.parse(body)));
  }
}
