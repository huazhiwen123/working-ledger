// apps/api/src/modules/auth/auth.module.ts —— 只做 provider 注册与 exports（P4）
import { Module } from "@nestjs/common";
import { WECHAT_PORT } from "../../adapters/pay/pay.port.js";
import { createWechatPort } from "../../adapters/wechat/wechat.factory.js";
import { PrismaService } from "../../common/prisma.service.js";
import { InMemorySessionStore, DbSessionStore, SESSION_STORE, type SessionStore } from "../../common/session-store.js";
import { TenantModule } from "../tenant/tenant.module.js";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import {
  AUTH_REPOSITORY,
  InMemoryAuthRepository,
  PrismaAuthRepository,
  type AuthRepository,
} from "./auth.repository.js";

@Module({
  imports: [TenantModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    PrismaService,
    InMemoryAuthRepository,
    {
      provide: AUTH_REPOSITORY,
      inject: [InMemoryAuthRepository, PrismaService],
      // 默认 db（member 表）；仅本地单测用 AUTH_DIRECTORY=memory。
      // 这里不调 loadConfig（契约导出脚本无完整 env）；prod 校验由 main.ts 启动时 loadConfig 兜底。
      useFactory: (memory: InMemoryAuthRepository, prisma: PrismaService): AuthRepository =>
        process.env.AUTH_DIRECTORY === "memory" ? memory : new PrismaAuthRepository(prisma),
    },
    {
      provide: SESSION_STORE,
      inject: [PrismaService],
      // 默认 db（app_session 表，重启不丢）；仅本地单测用 SESSION_STORE=memory。
      useFactory: (prisma: PrismaService): SessionStore =>
        process.env.SESSION_STORE === "memory" ? new InMemorySessionStore() : new DbSessionStore(prisma),
    },
    { provide: WECHAT_PORT, useFactory: createWechatPort },
  ],
  exports: [AuthService, SESSION_STORE],
})
export class AuthModule {}
