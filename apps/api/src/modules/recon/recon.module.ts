// apps/api/src/modules/recon/recon.module.ts —— 只做 provider 注册与 exports（P4）
import { Module } from "@nestjs/common";
import { PrismaService } from "../../common/prisma.service.js";
import { SecurityEventService } from "../../common/security-event.js";
import { ReconController } from "./recon.controller.js";
import { ReconService } from "./recon.service.js";
import { ReconRepository } from "./recon.repository.js";

@Module({
  controllers: [ReconController],
  providers: [ReconService, ReconRepository, PrismaService, SecurityEventService],
  exports: [ReconService],
})
export class ReconModule {}
