// apps/api/src/modules/recon/recon.controller.ts —— 控制器每个方法 ≤3 行（P4）
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query } from "@nestjs/common";
import { ok, PermCode } from "@wl/shared";
import { Perm } from "../../common/rbac.guard.js";
import { ReconService } from "./recon.service.js";
import {
  ReconDiffQueryDto,
  ReconRuleCodeParamDto,
  ReconRulePatchDto,
  ReconRunCreateDto,
  ReconRunIdDto,
  ReconSummaryQueryDto,
} from "./dto/recon.dto.js";

@Controller("v1/recon")
export class ReconController {
  constructor(@Inject(ReconService) private readonly service: ReconService) {}

  @Post("runs")
  @HttpCode(200)
  @Perm(PermCode.RECON_RUN)
  async createRun(@Body() body: unknown) {
    return ok(await this.service.createRun(ReconRunCreateDto.parse(body)));
  }

  @Get("runs/:runId")
  @Perm(PermCode.RECON_READ)
  async getRun(@Param() param: unknown) {
    return ok(await this.service.getRun(ReconRunIdDto.parse(param).runId));
  }

  @Get("diffs")
  @Perm(PermCode.RECON_READ)
  async listDiffs(@Query() query: unknown) {
    return ok(await this.service.listDiffs(ReconDiffQueryDto.parse(query)));
  }

  @Get("summary")
  @Perm(PermCode.RECON_READ)
  async getSummary(@Query() query: unknown) {
    const q = ReconSummaryQueryDto.parse(query);
    return ok(await this.service.getSummary(q.supplierId, q.period));
  }

  @Get("rules")
  @Perm(PermCode.RECON_READ)
  async getRules() {
    return ok(await this.service.getRules());
  }

  @Patch("rules/:code")
  @Perm(PermCode.RECON_RUN)
  async patchRule(@Param() param: unknown, @Body() body: unknown) {
    const code = ReconRuleCodeParamDto.parse(param).code;
    return ok(await this.service.patchRule(code, ReconRulePatchDto.parse(body)));
  }
}
