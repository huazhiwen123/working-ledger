// apps/api/src/modules/dispute/dispute.controller.ts —— W6 证据上传 + 争议查询 + 签名 URL + 关闭（P4：控制器方法极简）
// 权限：上传 recon.respond（仅 supplier，绑定收紧）；查询/签名 URL dispute.read；关闭 dispute.manage。
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ok, PermCode } from "@wl/shared";
import { Perm } from "../../common/rbac.guard.js";
import { BindingService } from "../tenant/binding.service.js";
import { DisputeService } from "./dispute.service.js";
import {
  CloseDisputeDto,
  DisputeEvidenceUrlParamDto,
  DisputeIdParamDto,
  DisputeListQueryDto,
  EvidenceUploadFormDto,
  type UploadedEvidence,
} from "./dto/dispute.dto.js";

// 体积校验由服务层统一返回 EVIDENCE_TOO_LARGE；此处只限制 multipart 段数（nginx client_max_body_size 20m 兜底）。
const UPLOAD_OPTIONS = { limits: { files: 1, fields: 5, parts: 6 } };

@Controller("v1/disputes")
export class DisputeController {
  constructor(
    @Inject(DisputeService) private readonly service: DisputeService,
    @Inject(BindingService) private readonly scopes: BindingService,
  ) {}

  @Post(":disputeId/evidence")
  @HttpCode(200)
  @Perm(PermCode.RECON_RESPOND)
  @UseInterceptors(FileInterceptor("file", UPLOAD_OPTIONS))
  async uploadEvidence(
    @Param() param: unknown,
    @UploadedFile() file: UploadedEvidence | undefined,
    @Body() body: unknown,
  ) {
    const { disputeId } = DisputeIdParamDto.parse(param);
    const { remark } = EvidenceUploadFormDto.parse(body ?? {});
    const supplierId = await this.scopes.requireSupplierId(undefined);
    return ok(await this.service.uploadEvidence({
      disputeId,
      supplierId,
      remark,
      buffer: file?.buffer ?? Buffer.alloc(0),
      contentType: file?.mimetype ?? "",
    }));
  }

  @Post(":disputeId/close")
  @HttpCode(200)
  @Perm(PermCode.DISPUTE_MANAGE)
  async close(@Param() param: unknown, @Body() body: unknown) {
    const { disputeId } = DisputeIdParamDto.parse(param);
    const { closeRemark } = CloseDisputeDto.parse(body ?? {});
    return ok(await this.service.closeDispute({ disputeId, closeRemark }));
  }

  @Get()
  @Perm(PermCode.DISPUTE_READ)
  async list(@Query() query: unknown) {
    const q = DisputeListQueryDto.parse(query);
    return ok(await this.service.listDisputes({ ...q, supplierId: await this.scopes.resolveSupplierId(q.supplierId) }));
  }

  @Get(":disputeId")
  @Perm(PermCode.DISPUTE_READ)
  async detail(@Param() param: unknown) {
    const { disputeId } = DisputeIdParamDto.parse(param);
    return ok(await this.service.getDisputeDetail(disputeId, await this.scopes.resolveSupplierId(undefined)));
  }

  @Get(":disputeId/evidence/:evidenceId/url")
  @Perm(PermCode.DISPUTE_READ)
  async evidenceUrl(@Param() param: unknown) {
    const { disputeId, evidenceId } = DisputeEvidenceUrlParamDto.parse(param);
    return ok(await this.service.issueEvidenceUrl(disputeId, evidenceId, await this.scopes.resolveSupplierId(undefined)));
  }
}
