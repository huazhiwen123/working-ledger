// apps/api/src/modules/tenant/tenant.module.ts —— W5 供应商绑定（member↔supplier）
import { Module } from "@nestjs/common";
import { PrismaService } from "../../common/prisma.service.js";
import { SecurityEventService } from "../../common/security-event.js";
import { BindingController } from "./binding.controller.js";
import { BindingService } from "./binding.service.js";
import { PrismaBindingRepository, TENANT_BINDING_REPOSITORY } from "./binding.repository.js";

@Module({
  controllers: [BindingController],
  providers: [
    BindingService,
    PrismaBindingRepository,
    { provide: TENANT_BINDING_REPOSITORY, useExisting: PrismaBindingRepository },
    PrismaService,
    SecurityEventService,
  ],
  exports: [BindingService],
})
export class TenantModule {}
