// apps/api/src/modules/recon/attendance/attendance.controller.ts —— 控制器每个方法 ≤3 行（P4）
// 路由与权限见 docs/W4差异比对设计方案.md §6：POST preview / POST imports 用 recon.run，GET template 用 recon.read。
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Post,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ok, PermCode } from "@wl/shared";
import { Perm } from "../../../common/rbac.guard.js";
import { MAX_XLSX_BYTES, type UploadedXlsx } from "../../timesheet/import/xlsx-reader.js";
import { AttendanceService } from "./attendance.service.js";
import { AttendanceImportFormDto } from "./dto/attendance.dto.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const UPLOAD_OPTIONS = { limits: { fileSize: MAX_XLSX_BYTES, files: 1 } };

@Controller("v1/recon/attendance")
export class AttendanceController {
  constructor(@Inject(AttendanceService) private readonly service: AttendanceService) {}

  @Post("preview")
  @HttpCode(200)
  @Perm(PermCode.RECON_RUN)
  @UseInterceptors(FileInterceptor("file", UPLOAD_OPTIONS))
  async preview(@UploadedFile() file: UploadedXlsx | undefined, @Body() body: unknown) {
    return ok(await this.service.preview(file, AttendanceImportFormDto.parse(body)));
  }

  @Post("imports")
  @HttpCode(200)
  @Perm(PermCode.RECON_RUN)
  @UseInterceptors(FileInterceptor("file", UPLOAD_OPTIONS))
  async submit(@UploadedFile() file: UploadedXlsx | undefined, @Body() body: unknown) {
    return this.service.import(file, AttendanceImportFormDto.parse(body));
  }

  @Get("template")
  @Perm(PermCode.RECON_READ)
  @Header("Content-Type", XLSX_MIME)
  @Header("Content-Disposition", 'attachment; filename="attendance-import-v1.xlsx"')
  getTemplate(): StreamableFile {
    return new StreamableFile(this.service.getTemplate());
  }
}
