// apps/api/src/modules/auth/auth.module.ts —— 只做 provider 注册与 exports（P4）
import { Module } from "@nestjs/common";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import { InMemoryAuthRepository } from "./auth.repository.js";

@Module({
  controllers: [AuthController],
  providers: [AuthService, InMemoryAuthRepository],
  exports: [AuthService],
})
export class AuthModule {}
