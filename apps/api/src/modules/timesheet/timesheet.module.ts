// apps/api/src/modules/timesheet/timesheet.module.ts —— 只做 provider 注册与 exports（P4）
import { Module } from "@nestjs/common";
import { PrismaService } from "../../common/prisma.service.js";
import { SecurityEventService } from "../../common/security-event.js";
import { TenantModule } from "../tenant/tenant.module.js";
import { TimesheetController } from "./timesheet.controller.js";
import { TimesheetService } from "./timesheet.service.js";
import { TimesheetRepository } from "./timesheet.repository.js";
import { ImportController } from "./import/import.controller.js";
import { ImportService } from "./import/import.service.js";
import { ImportRepository } from "./import/import.repository.js";
import { EntryController } from "./entry/entry.controller.js";
import { EntryService } from "./entry/entry.service.js";
import { EntryRepository } from "./entry/entry.repository.js";

@Module({
  imports: [TenantModule],
  controllers: [TimesheetController, ImportController, EntryController],
  providers: [
    TimesheetService,
    TimesheetRepository,
    ImportService,
    ImportRepository,
    EntryService,
    EntryRepository,
    PrismaService,
    SecurityEventService,
  ],
  exports: [TimesheetService],
})
export class TimesheetModule {}
