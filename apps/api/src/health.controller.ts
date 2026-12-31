// apps/api/src/health.controller.ts —— 显式开放路由（无 @Perm）
import { Controller, Get } from "@nestjs/common";
import { ok } from "@wl/shared";

@Controller("health")
export class HealthController {
  @Get()
  status() {
    return ok({ status: "ok" });
  }
}
