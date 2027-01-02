// apps/api/src/modules/dispute/dispute-admin.controller.ts —— W6 超期升级手动入口（本租户；dispute.manage）
// 定时 sweep 为非 HTTP 任务不占路由；本端点供运维/真实 PG 用例/compose 冒烟兜底。
import { Controller, HttpCode, Inject, Post } from "@nestjs/common";
import { ok, PermCode } from "@wl/shared";
import { Perm } from "../../common/rbac.guard.js";
import { DisputeSweepService } from "./dispute-sweep.service.js";

@Controller("v1/admin/disputes")
export class DisputeAdminController {
  constructor(@Inject(DisputeSweepService) private readonly sweepService: DisputeSweepService) {}

  @Post("sweep")
  @HttpCode(200)
  @Perm(PermCode.DISPUTE_MANAGE)
  async sweep() {
    return ok(await this.sweepService.sweepCurrentTenant());
  }
}
