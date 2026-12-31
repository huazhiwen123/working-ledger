// apps/api/src/modules/timesheet/timesheet.module.ts —— 只做 provider 注册与 exports（P4）
import { Module } from "@nestjs/common";
import { PrismaService } from "../../common/prisma.service.js";
import { SecurityEventService } from "../../common/security-event.js";
import { TimesheetController } from "./timesheet.controller.js";
import { TimesheetService } from "./timesheet.service.js";
import { TimesheetRepository } from "./timesheet.repository.js";

@Module({
  controllers: [TimesheetController],
  providers: [TimesheetService, TimesheetRepository, PrismaService, SecurityEventService],
  exports: [TimesheetService],
})
export class TimesheetModule {}
