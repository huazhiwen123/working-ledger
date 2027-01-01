// apps/api/src/modules/recon/recon.controller.ts —— 控制器每个方法 ≤3 行（P4）
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Res, StreamableFile } from "@nestjs/common";
import { ok, PermCode } from "@wl/shared";
import { Perm } from "../../common/rbac.guard.js";
import { BindingService } from "../tenant/binding.service.js";
import { ReconService } from "./recon.service.js";
import { ReconRespondService } from "./recon-respond.service.js";
import {
  ReconDiffExportQueryDto,
  ReconDiffIdParamDto,
  ReconDiffQueryDto,
  ReconRespondBatchDto,
  ReconRespondDto,
  ReconRuleCodeParamDto,
  ReconRulePatchDto,
  ReconRunCreateDto,
  ReconRunIdDto,
  ReconSummaryQueryDto,
} from "./dto/recon.dto.js";

const CSV_MIME = "text/csv; charset=utf-8";
const PDF_MIME = "application/pdf";

interface HeaderWriter {
  setHeader(name: string, value: string | string[]): void;
}

interface DownloadFile {
  body: Buffer;
  filename: string;
}

function sendAttachment(res: HeaderWriter, file: DownloadFile, contentType: string): StreamableFile {
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Disposition", `attachment; filename="${file.filename}"`);
  res.setHeader("Content-Length", String(file.body.length));
  return new StreamableFile(file.body);
}

@Controller("v1/recon")
export class ReconController {
  constructor(
    @Inject(ReconService) private readonly service: ReconService,
    @Inject(ReconRespondService) private readonly responder: ReconRespondService,
    @Inject(BindingService) private readonly scopes: BindingService,
  ) {}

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

  @Get("runs/:runId/report.pdf")
  @Perm(PermCode.RECON_EXPORT)
  async reportPdf(@Param() param: unknown, @Res({ passthrough: true }) res: HeaderWriter) {
    const runId = ReconRunIdDto.parse(param).runId;
    return sendAttachment(res, await this.service.reportPdf(runId, await this.scopes.resolveSupplierId(undefined)), PDF_MIME);
  }

  @Get("diffs")
  @Perm(PermCode.RECON_READ)
  async listDiffs(@Query() query: unknown) {
    const q = ReconDiffQueryDto.parse(query);
    return ok(await this.service.listDiffs({ ...q, supplierId: await this.scopes.requireSupplierId(q.supplierId) }));
  }

  @Post("diffs/:diffId/respond")
  @HttpCode(200)
  @Perm(PermCode.RECON_RESPOND)
  async respond(@Param() param: unknown, @Body() body: unknown) {
    const diffId = ReconDiffIdParamDto.parse(param).diffId;
    const supplierId = await this.scopes.requireSupplierId(undefined);
    return ok(await this.responder.respond(diffId, ReconRespondDto.parse(body), supplierId));
  }

  @Post("diffs/respond-batch")
  @HttpCode(200)
  @Perm(PermCode.RECON_RESPOND)
  async respondBatch(@Body() body: unknown) {
    const supplierId = await this.scopes.requireSupplierId(undefined);
    return ok(await this.responder.respondBatch(ReconRespondBatchDto.parse(body), supplierId));
  }

  @Get("diffs/export")
  @Perm(PermCode.RECON_EXPORT)
  async exportDiffs(@Query() query: unknown, @Res({ passthrough: true }) res: HeaderWriter) {
    const q = ReconDiffExportQueryDto.parse(query);
    return sendAttachment(res, await this.service.exportCsv({ ...q, supplierId: await this.scopes.requireSupplierId(q.supplierId) }), CSV_MIME);
  }

  @Get("summary")
  @Perm(PermCode.RECON_READ)
  async getSummary(@Query() query: unknown) {
    const q = ReconSummaryQueryDto.parse(query);
    return ok(await this.service.getSummary(await this.scopes.requireSupplierId(q.supplierId), q.period));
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
