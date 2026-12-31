// apps/api/src/app.module.ts —— 五道请求链的装配点
import { Module, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { AuditInterceptor } from "./common/audit.interceptor.js";
import { AuthMiddleware } from "./common/auth.middleware.js";
import { AppExceptionFilter } from "./common/exception.filter.js";
import { PrismaService } from "./common/prisma.service.js";
import { RbacGuard } from "./common/rbac.guard.js";
import { HealthController } from "./health.controller.js";
import { AuthModule } from "./modules/auth/auth.module.js";
import { TimesheetModule } from "./modules/timesheet/timesheet.module.js";

@Module({
  imports: [AuthModule, TimesheetModule],
  controllers: [HealthController],
  providers: [
    PrismaService,
    { provide: APP_FILTER, useClass: AppExceptionFilter },
    { provide: APP_GUARD, useClass: RbacGuard },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(AuthMiddleware).exclude("health", "v1/auth/session").forRoutes("*");
  }
}
