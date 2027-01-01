// apps/api/src/modules/timesheet/entry/entry.controller.ts —— 控制器每个方法 ≤3 行（P4）
import { Body, Controller, HttpCode, Inject, Post } from "@nestjs/common";
import { PermCode } from "@wl/shared";
import { Perm } from "../../../common/rbac.guard.js";
import { BindingService } from "../../tenant/binding.service.js";
import { EntryService } from "./entry.service.js";
import { TimesheetEntryCreateDto } from "./dto/entry.dto.js";

@Controller("v1/timesheet")
export class EntryController {
  constructor(
    @Inject(EntryService) private readonly service: EntryService,
    @Inject(BindingService) private readonly scopes: BindingService,
  ) {}

  /** supplier 自助逐日申报：supplierId 一律取会话绑定值（工厂批量仍走 W3 导入，直调此接口 422 SUPPLIER_REQUIRED）。 */
  @Post("entries")
  @HttpCode(200)
  @Perm(PermCode.TIMESHEET_IMPORT)
  async create(@Body() body: unknown) {
    const dto = TimesheetEntryCreateDto.parse(body);
    return this.service.create(dto, await this.scopes.requireSupplierId(undefined));
  }
}
