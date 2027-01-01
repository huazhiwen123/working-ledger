// apps/api/src/modules/recon/attendance/attendance.service.ts —— W4 D9 考勤导入编排（唯一业务入口）
// 口径见 docs/W4差异比对设计方案.md D9 方案 A：复用 W3 管线（模板 / 表头识别 / 工人匹配 / 整批原子 / 幂等），
// 仅替换列定义、行规则与落库表（import_batch.kind = ATTENDANCE → attendance_record）。
import { Inject, Injectable } from "@nestjs/common";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, ok, type Result } from "@wl/shared";
import { AppError } from "@wl/shared";
import { currentContext } from "../../../common/tenant-context.js";
import { pickSheet, safeFileName, sha256Hex } from "../../timesheet/import/import-flow.js";
import type { ImportBatchSummary } from "../../timesheet/import/dto/import.dto.js";
import { parseWorkbook, validateUploadFile, type UploadedXlsx, type XlsxSheet } from "../../timesheet/import/xlsx-reader.js";
import { planWorkerAssignment, type PlannedRowOf } from "../../timesheet/import/worker-resolve.js";
import {
  collectValidAttendance,
  countAttendanceErrorRows,
  noAttendanceDataRows,
  requireAttendanceHeader,
  requireAttendanceMapping,
  toAttendanceInputRows,
  toAttendanceRowInput,
} from "./attendance-flow.js";
import { buildSampleRows, describeSheet } from "./attendance-preview.js";
import {
  AttendanceRepository,
  type AttendanceBatchBaseInput,
  type AttendanceRejectedInput,
} from "./attendance.repository.js";
import { evaluateAttendanceRows, type NormalizedAttendanceRow } from "./attendance-rules.js";
import { ATTENDANCE_TEMPLATE_FILE, type AttendanceMappingResolution } from "./attendance-template.js";
import type {
  AttendanceImportFormDto,
  AttendancePreviewResult,
} from "./dto/attendance.dto.js";

const TEMPLATE_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../resources/templates",
  ATTENDANCE_TEMPLATE_FILE,
);

interface ResolvedSheet {
  headerRow: number;
  resolution: AttendanceMappingResolution;
  inputRows: ReturnType<typeof toAttendanceInputRows>;
}

/** 表头识别 + 映射校验 + 数据行切片（表头 / 映射失败抛 422 columnErrors）。 */
function resolveSheet(
  sheet: XlsxSheet,
  mapping?: Readonly<Record<string, string>>,
): ResolvedSheet {
  const header = requireAttendanceHeader(sheet);
  const resolution = requireAttendanceMapping(sheet, header.rowIndex, mapping);
  return { headerRow: header.rowIndex + 1, resolution, inputRows: toAttendanceInputRows(sheet.rows, header.rowIndex) };
}

@Injectable()
export class AttendanceService {
  constructor(@Inject(AttendanceRepository) private readonly repo: AttendanceRepository) {}

  /** 预览：解析 + 表头/映射识别 + 逐行评估（只读，不落库）。 */
  async preview(file: UploadedXlsx | undefined, form: AttendanceImportFormDto): Promise<AttendancePreviewResult> {
    const valid = validateUploadFile(file);
    const workbook = await parseWorkbook(valid.buffer);
    const tenantId = currentContext().tenantId;
    await this.assertSupplier(form.supplierId, tenantId);
    const sheet = pickSheet(workbook.sheets, form.sheet);
    const { headerRow, resolution, inputRows } = resolveSheet(sheet, form.mapping);
    const evaluated = evaluateAttendanceRows(inputRows, resolution.mapping, {
      period: form.period,
      supplierId: form.supplierId,
    });
    const workers = await this.repo.listWorkers(form.supplierId, tenantId);
    const plan = planWorkerAssignment(collectValidAttendance(evaluated.outcomes), workers, resolution.mapping);
    return {
      sheets: workbook.sheets.map(describeSheet),
      selectedSheet: sheet.name,
      headerRow,
      mapping: resolution.mapping,
      unmappedColumns: resolution.unmappedColumns,
      missingRequired: [...resolution.missingRequired],
      sampleRows: buildSampleRows(inputRows, resolution.mapping, form.period),
      totalRows: evaluated.totalRows,
      ignoredRows: evaluated.ignoredRows,
      errorRows: countAttendanceErrorRows(evaluated.outcomes, plan.errors),
    };
  }

  /** 导入：整批原子——任一行错误整批 REJECTED（0 行入库）；同文件 / 同账期 ATTENDANCE 已导入幂等返回原批次。 */
  async import(file: UploadedXlsx | undefined, form: AttendanceImportFormDto): Promise<Result<ImportBatchSummary>> {
    const valid = validateUploadFile(file);
    const { tenantId, userId } = currentContext();
    const sha = sha256Hex(valid.buffer);
    await this.assertSupplier(form.supplierId, tenantId);
    const duplicate = await this.findDuplicate(tenantId, sha, form.supplierId, form.period);
    if (duplicate !== null) return fail("DUPLICATE_IMPORT", duplicate);

    const workbook = await parseWorkbook(valid.buffer);
    const sheet = pickSheet(workbook.sheets, form.sheet);
    const { resolution, inputRows } = resolveSheet(sheet, form.mapping);
    const evaluated = evaluateAttendanceRows(inputRows, resolution.mapping, {
      period: form.period,
      supplierId: form.supplierId,
    });
    if (evaluated.validRows === 0 && evaluated.errorRows === 0) throw noAttendanceDataRows();
    const workers = await this.repo.listWorkers(form.supplierId, tenantId);
    const plan = planWorkerAssignment(collectValidAttendance(evaluated.outcomes), workers, resolution.mapping);
    const base: AttendanceBatchBaseInput = {
      tenantId,
      supplierId: form.supplierId,
      period: form.period,
      fileName: safeFileName(valid.originalname),
      fileSha256: sha,
      mapping: resolution.mapping,
      totalRows: evaluated.totalRows,
      ignoredRows: evaluated.ignoredRows,
      createdBy: userId,
    };
    const errors = [...evaluated.errors, ...plan.errors];
    if (errors.length > 0) {
      const errorRows = countAttendanceErrorRows(evaluated.outcomes, plan.errors);
      return this.rejectBatch(base, errors, errorRows, tenantId, sha, form);
    }
    return this.persistImported(base, plan.rows, tenantId, sha, form);
  }

  /** 模板 v1（由 scripts/gen-attendance-template.mjs 生成，随代码版本化）。 */
  getTemplate(): Buffer {
    return readFileSync(TEMPLATE_PATH);
  }

  private async assertSupplier(supplierId: string, tenantId: string): Promise<void> {
    if (!(await this.repo.supplierExists(supplierId, tenantId))) throw new AppError("RESOURCE_NOT_FOUND", 404);
  }

  private async findDuplicate(
    tenantId: string,
    sha: string,
    supplierId: string,
    period: string,
  ): Promise<ImportBatchSummary | null> {
    const bySha = await this.repo.findBatchBySha(sha, tenantId);
    if (bySha !== null) return bySha;
    return this.repo.findImportedBatch(supplierId, period, tenantId);
  }

  private async rejectBatch(
    base: AttendanceBatchBaseInput,
    errors: AttendanceRejectedInput["errors"],
    errorRows: number,
    tenantId: string,
    sha: string,
    form: AttendanceImportFormDto,
  ): Promise<Result<ImportBatchSummary>> {
    const summary = await this.repo.saveRejectedBatch({ ...base, errorRows, errors });
    if (summary !== null) return fail("IMPORT_ROW_INVALID", summary);
    return this.duplicateOrThrow(tenantId, sha, form);
  }

  private async persistImported(
    base: AttendanceBatchBaseInput,
    rows: readonly PlannedRowOf<NormalizedAttendanceRow>[],
    tenantId: string,
    sha: string,
    form: AttendanceImportFormDto,
  ): Promise<Result<ImportBatchSummary>> {
    const summary = await this.repo.saveImportedBatch({ ...base, rows: rows.map(toAttendanceRowInput) });
    if (summary !== null) return ok(summary);
    return this.duplicateOrThrow(tenantId, sha, form);
  }

  private async duplicateOrThrow(
    tenantId: string,
    sha: string,
    form: AttendanceImportFormDto,
  ): Promise<Result<ImportBatchSummary>> {
    const duplicate = await this.findDuplicate(tenantId, sha, form.supplierId, form.period);
    if (duplicate !== null) return fail("DUPLICATE_IMPORT", duplicate);
    throw new Error("ATTENDANCE_IMPORT_UNIQUE_CONFLICT_WITHOUT_EXISTING_BATCH");
  }
}
