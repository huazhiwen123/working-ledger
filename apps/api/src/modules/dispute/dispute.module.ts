// apps/api/src/modules/dispute/dispute.module.ts —— 只做 provider 注册与 exports（P4）
import { Module } from "@nestjs/common";
import { createStoragePort } from "../../adapters/storage/storage.factory.js";
import { STORAGE_PORT } from "../../adapters/storage/storage.port.js";
import { PrismaService } from "../../common/prisma.service.js";
import { SecurityEventService } from "../../common/security-event.js";
import { TenantModule } from "../tenant/tenant.module.js";
import { DisputeController } from "./dispute.controller.js";
import { DisputeService } from "./dispute.service.js";
import { DisputeRepository } from "./dispute.repository.js";

@Module({
  imports: [TenantModule],
  controllers: [DisputeController],
  providers: [
    DisputeService,
    DisputeRepository,
    PrismaService,
    SecurityEventService,
    { provide: STORAGE_PORT, useFactory: createStoragePort },
  ],
  exports: [DisputeService],
})
export class DisputeModule {}
