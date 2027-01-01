// apps/api/src/modules/recon/recon.module.ts —— 只做 provider 注册与 exports（P4）
import { Module } from "@nestjs/common";
import { PrismaService } from "../../common/prisma.service.js";
import { SecurityEventService } from "../../common/security-event.js";
import { DisputeModule } from "../dispute/dispute.module.js";
import { TenantModule } from "../tenant/tenant.module.js";
import { ReconController } from "./recon.controller.js";
import { ReconService } from "./recon.service.js";
import { ReconRepository } from "./recon.repository.js";
import { ReconRespondService } from "./recon-respond.service.js";
import { ReconRespondRepository } from "./recon-respond.repository.js";
import { AttendanceController } from "./attendance/attendance.controller.js";
import { AttendanceService } from "./attendance/attendance.service.js";
import { AttendanceRepository } from "./attendance/attendance.repository.js";

@Module({
  imports: [TenantModule, DisputeModule],
  controllers: [ReconController, AttendanceController],
  providers: [
    ReconService,
    ReconRepository,
    ReconRespondService,
    ReconRespondRepository,
    AttendanceService,
    AttendanceRepository,
    PrismaService,
    SecurityEventService,
  ],
  exports: [ReconService],
})
export class ReconModule {}
