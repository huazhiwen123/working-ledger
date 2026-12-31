// apps/api/src/modules/timesheet/import/import.service.ts —— W3 工时导入编排（唯一业务入口，P9）
// 口径见 docs/W3工时导入设计方案.md §6.5 / D1—D11：整批原子、整批留痕、同文件/同账期幂等、PII 不落库。
import { Inject, Injectable } from "@nestjs/common";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AppError, fail, ok, type Result } from "@wl/shared";
import { currentContext } from "../../../common/tenant-context.js";
import {
  collectValid,
  countErrorRows,
  pickSheet,
  requireHeader,
  requireMapping,
  safeFileName,
  sha256Hex,
  toImportedRowInput,
  toInputRows,
} from "./import-flow.js";
import { ImportRepository, type BatchBaseInput, type ImportedBatchInput } from "./import.repository.js";
import { evaluateRows, type ImportRowError } from "./row-rules.js";
import { parseWorkbook, validateUploadFile, type UploadedXlsx, type XlsxSheet } from "./xlsx-reader.js";
import { buildSampleRows, describeSheet } from "./preview-format.js";
import { planWorkerAssignment, type PlannedRow } from "./worker-resolve.js";
import type {
  ImportBatchSummary,
  ImportPreviewFormDto,
  ImportPreviewResult,
  ImportSubmitFormDto,
} from "./dto/import.dto.js";
import type { MappingResolution } from "./template.js";

const TEMPLATE_FILE = "timesheet-import-v1.xlsx";
const TEMPLATE_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../resources/templates", TEMPLATE_FILE);

function noDataRows(): AppError {
  return new AppError("VALIDATION_FAILED", 422, { reason: "NO_DATA_ROWS", message: "未找到可导入的数据行" });
}

/** 表头识别 + 映射校验 + 数据行切片（表头 / 映射失败抛 422 columnErrors）。 */
function resolveSheet(
  sheet: XlsxSheet,
  mapping?: Readonly<Record<string, string>>,
): { headerRow: number; resolution: MappingResolution; inputRows: ReturnType<typeof toInputRows> } {
  const header = requireHeader(sheet);
  const resolution = requireMapping(sheet, header.rowIndex, mapping);
  return { headerRow: header.rowIndex + 1, resolution, inputRows: toInputRows(sheet.rows, header.rowIndex) };
}

@Injectable()
export class ImportService {
  constructor(@Inject(ImportRepository) private readonly repo: ImportRepository) {}

  /** 预览：解析 + 表头/映射识别 + 逐行评估（只读，不落库）。 */
  async preview(file: UploadedXlsx | undefined, form: ImportPreviewFormDto): Promise<ImportPreviewResult> {
    const valid = validateUploadFile(file);
    const workbook = await parseWorkbook(valid.buffer);
    const tenantId = currentContext().tenantId;
    await this.assertSupplier(form.supplierId, tenantId);
    const sheet = pickSheet(workbook.sheets, form.sheet);
    const { headerRow, resolution, inputRows } = resolveSheet(sheet, form.mapping);
    const evaluated = evaluateRows(inputRows, resolution.mapping, {
      period: form.period,
      supplierId: form.supplierId,
      defaultRateCents: 0,
    });
    const workers = await this.repo.listWorkers(form.supplierId, tenantId);
    const plan = planWorkerAssignment(collectValid(evaluated.outcomes), workers, resolution.mapping);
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
      errorRows: countErrorRows(evaluated.outcomes, plan.errors),
    };
  }

  /** 导入：整批原子——任一行错误整批 REJECTED（0 行入库）；同文件 / 同账期 IMPORTED 幂等返回原批次。 */
  async import(file: UploadedXlsx | undefined, form: ImportSubmitFormDto): Promise<Result<ImportBatchSummary>> {
    const valid = validateUploadFile(file);
    const { tenantId, userId } = currentContext();
    const sha = sha256Hex(valid.buffer);
    await this.assertSupplier(form.supplierId, tenantId);
    const duplicate = await this.findDuplicate(tenantId, sha, form.supplierId, form.period);
    if (duplicate !== null) return fail("DUPLICATE_IMPORT", duplicate);

    const workbook = await parseWorkbook(valid.buffer);
    const sheet = pickSheet(workbook.sheets, form.sheet);
    const { resolution, inputRows } = resolveSheet(sheet, form.mapping);
    const evaluated = evaluateRows(inputRows, resolution.mapping, {
      period: form.period,
      supplierId: form.supplierId,
      defaultRateCents: form.rateCents,
    });
    if (evaluated.validRows === 0 && evaluated.errorRows === 0) throw noDataRows();
    const workers = await this.repo.listWorkers(form.supplierId, tenantId);
    const plan = planWorkerAssignment(collectValid(evaluated.outcomes), workers, resolution.mapping);
    const errors = [...evaluated.errors, ...plan.errors];
    const base: BatchBaseInput = {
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
    if (errors.length > 0) {
      const errorRows = countErrorRows(evaluated.outcomes, plan.errors);
      return this.rejectBatch(base, errors, errorRows, tenantId, sha, form);
    }
    return this.persistImported(base, plan.rows, tenantId, sha, form);
  }

  async getBatch(batchId: string): Promise<ImportBatchSummary> {
    const { tenantId } = currentContext();
    const summary = await this.repo.findBatchById(batchId, tenantId);
    if (summary === null) throw new AppError("RESOURCE_NOT_FOUND", 404);
    return summary;
  }

  /** 模板 v1（由 scripts/gen-timesheet-template.mjs 生成，随代码版本化）。 */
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
    base: BatchBaseInput,
    errors: ImportRowError[],
    errorRows: number,
    tenantId: string,
    sha: string,
    form: ImportSubmitFormDto,
  ): Promise<Result<ImportBatchSummary>> {
    const summary = await this.repo.saveRejectedBatch({ ...base, errorRows, errors });
    if (summary !== null) return fail("IMPORT_ROW_INVALID", summary);
    return this.duplicateOrThrow(tenantId, sha, form);
  }

  private async persistImported(
    base: BatchBaseInput,
    rows: readonly PlannedRow[],
    tenantId: string,
    sha: string,
    form: ImportSubmitFormDto,
  ): Promise<Result<ImportBatchSummary>> {
    const input: ImportedBatchInput = { ...base, rows: rows.map(toImportedRowInput) };
    const summary = await this.repo.saveImportedBatch(input);
    if (summary !== null) return ok(summary);
    return this.duplicateOrThrow(tenantId, sha, form);
  }

  private async duplicateOrThrow(
    tenantId: string,
    sha: string,
    form: ImportSubmitFormDto,
  ): Promise<Result<ImportBatchSummary>> {
    const duplicate = await this.findDuplicate(tenantId, sha, form.supplierId, form.period);
    if (duplicate !== null) return fail("DUPLICATE_IMPORT", duplicate);
    throw new Error("IMPORT_UNIQUE_CONFLICT_WITHOUT_EXISTING_BATCH");
  }
}
