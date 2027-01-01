// apps/api/src/modules/timesheet/import/import.controller.ts —— 控制器每个方法 ≤3 行（P4）
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ok, PermCode } from "@wl/shared";
import { Perm } from "../../../common/rbac.guard.js";
import { BindingService } from "../../tenant/binding.service.js";
import { ImportService } from "./import.service.js";
import { ImportBatchIdDto, ImportPreviewFormDto, ImportSubmitFormDto } from "./dto/import.dto.js";
import { MAX_XLSX_BYTES, type UploadedXlsx } from "./xlsx-reader.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** 未指定 storage 时 multer 默认内存存储；fileSize 超限由异常过滤器映射为 422 FILE_TOO_LARGE。 */
const UPLOAD_OPTIONS = { limits: { fileSize: MAX_XLSX_BYTES, files: 1 } };

@Controller("v1/timesheet/imports")
export class ImportController {
  constructor(
    @Inject(ImportService) private readonly service: ImportService,
    @Inject(BindingService) private readonly scopes: BindingService,
  ) {}

  @Post("preview")
  @HttpCode(200)
  @Perm(PermCode.TIMESHEET_IMPORT)
  @UseInterceptors(FileInterceptor("file", UPLOAD_OPTIONS))
  async preview(@UploadedFile() file: UploadedXlsx | undefined, @Body() body: unknown) {
    const form = ImportPreviewFormDto.parse(body);
    return ok(await this.service.preview(file, { ...form, supplierId: await this.scopes.requireSupplierId(form.supplierId) }));
  }

  @Post()
  @HttpCode(200)
  @Perm(PermCode.TIMESHEET_IMPORT)
  @UseInterceptors(FileInterceptor("file", UPLOAD_OPTIONS))
  async submit(@UploadedFile() file: UploadedXlsx | undefined, @Body() body: unknown) {
    const form = ImportSubmitFormDto.parse(body);
    return this.service.import(file, { ...form, supplierId: await this.scopes.requireSupplierId(form.supplierId) });
  }

  @Get("template")
  @Perm(PermCode.TIMESHEET_READ)
  @Header("Content-Type", XLSX_MIME)
  @Header("Content-Disposition", 'attachment; filename="timesheet-import-v1.xlsx"')
  getTemplate(): StreamableFile {
    return new StreamableFile(this.service.getTemplate());
  }

  @Get(":batchId")
  @Perm(PermCode.TIMESHEET_READ)
  async getBatch(@Param() param: unknown) {
    return ok(await this.service.getBatch(ImportBatchIdDto.parse(param).batchId));
  }
}
