// apps/api/src/app.module.ts —— 五道请求链的装配点
import { Module, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { AuditInterceptor } from "./common/audit.interceptor.js";
import { AuthMiddleware } from "./common/auth.middleware.js";
import { AppExceptionFilter } from "./common/exception.filter.js";
import { LoginRateLimitMiddleware, RATE_LIMIT_STORE, createRateLimitStore } from "./common/login-rate-limit.js";
import { PrismaService } from "./common/prisma.service.js";
import { RbacGuard } from "./common/rbac.guard.js";
import { HealthController } from "./health.controller.js";
import { AuthModule } from "./modules/auth/auth.module.js";
import { BillingModule } from "./modules/billing/billing.module.js";
import { DisputeModule } from "./modules/dispute/dispute.module.js";
import { ReconModule } from "./modules/recon/recon.module.js";
import { TimesheetModule } from "./modules/timesheet/timesheet.module.js";
import { TenantModule } from "./modules/tenant/tenant.module.js";

@Module({
  imports: [AuthModule, TenantModule, TimesheetModule, BillingModule, DisputeModule, ReconModule],
  controllers: [HealthController],
  providers: [
    PrismaService,
    {
      provide: RATE_LIMIT_STORE,
      // 默认 Redis（多副本共享窗口）；仅本地单测用 RATE_LIMIT_STORE=memory。
      // 这里不调 loadConfig（契约导出脚本无完整 env）；prod 校验由 main.ts 启动时 loadConfig 兜底。
      useFactory: () => createRateLimitStore(process.env),
    },
    { provide: APP_FILTER, useClass: AppExceptionFilter },
    { provide: APP_GUARD, useClass: RbacGuard },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // L6 登录限流：两个免认证登录入口先过限流（超阈值 429 RATE_LIMITED）
    consumer.apply(LoginRateLimitMiddleware).forRoutes("v1/auth/session", "v1/auth/wechat");
    // 登录入口免认证：账号登录（session）与小程序 code2Session 登录（wechat）
    consumer.apply(AuthMiddleware).exclude("health", "v1/auth/session", "v1/auth/wechat").forRoutes("*");
  }
}
