// apps/api/src/modules/dispute/dispute.module.ts —— 只做 provider 注册与 exports（P4）
import { Module } from "@nestjs/common";
import { PrismaService } from "../../common/prisma.service.js";
import { DisputeService } from "./dispute.service.js";
import { DisputeRepository } from "./dispute.repository.js";

@Module({
  providers: [DisputeService, DisputeRepository, PrismaService],
  exports: [DisputeService],
})
export class DisputeModule {}
