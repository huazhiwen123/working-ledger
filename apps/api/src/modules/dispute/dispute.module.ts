// apps/api/src/modules/dispute/dispute.module.ts —— 只做 provider 注册与 exports（P4）
import { Module } from "@nestjs/common";
import { createStoragePort } from "../../adapters/storage/storage.factory.js";
import { STORAGE_PORT } from "../../adapters/storage/storage.port.js";
import { DISPUTE_CONFIG, loadDisputeConfig } from "../../common/config.js";
import { PrismaService } from "../../common/prisma.service.js";
import { SecurityEventService } from "../../common/security-event.js";
import { TenantModule } from "../tenant/tenant.module.js";
import { DisputeAdminController } from "./dispute-admin.controller.js";
import { DisputeController } from "./dispute.controller.js";
import { DisputeService } from "./dispute.service.js";
import { DisputeSweepService } from "./dispute-sweep.service.js";
import { DisputeRepository } from "./dispute.repository.js";

@Module({
  imports: [TenantModule],
  controllers: [DisputeController, DisputeAdminController],
  providers: [
    DisputeService,
    DisputeRepository,
    DisputeSweepService,
    PrismaService,
    SecurityEventService,
    { provide: STORAGE_PORT, useFactory: createStoragePort },
    { provide: DISPUTE_CONFIG, useFactory: () => loadDisputeConfig(process.env) },
  ],
  exports: [DisputeService],
})
export class DisputeModule {}
