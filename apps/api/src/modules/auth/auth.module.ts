// apps/api/src/modules/auth/auth.module.ts —— 只做 provider 注册与 exports（P4）
import { Module } from "@nestjs/common";
import { WECHAT_PORT } from "../../adapters/pay/pay.port.js";
import { createWechatPort } from "../../adapters/wechat/wechat.factory.js";
import { InMemorySessionStore, SESSION_STORE } from "../../common/session-store.js";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import { InMemoryAuthRepository } from "./auth.repository.js";

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    InMemoryAuthRepository,
    { provide: SESSION_STORE, useClass: InMemorySessionStore },
    { provide: WECHAT_PORT, useFactory: createWechatPort },
  ],
  exports: [AuthService, SESSION_STORE],
})
export class AuthModule {}
