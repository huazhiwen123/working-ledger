// apps/api/src/modules/billing/billing.module.ts —— 只做 provider 注册与 exports（P4）
// WECHAT_PORT 复用全局工厂（local/fake、prod+AppSecret/real）；台账/账单（步骤 4）与回调（步骤 5）同模块扩展。
import { Module } from "@nestjs/common";
import { createWechatPort } from "../../adapters/wechat/wechat.factory.js";
import { WECHAT_PORT } from "../../adapters/pay/pay.port.js";
import { PrismaService } from "../../common/prisma.service.js";
import { SecurityEventService } from "../../common/security-event.js";
import { BillingController } from "./billing.controller.js";
import { BillingRepository } from "./billing.repository.js";
import { BillingService } from "./billing.service.js";

@Module({
  controllers: [BillingController],
  providers: [
    BillingService,
    BillingRepository,
    PrismaService,
    SecurityEventService,
    { provide: WECHAT_PORT, useFactory: createWechatPort },
  ],
  exports: [BillingService],
})
export class BillingModule {}
