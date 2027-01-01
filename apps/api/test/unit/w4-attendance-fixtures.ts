// apps/api/test/unit/w4-attendance-fixtures.ts —— W4 D9 考勤导入单测共用夹具（内存 FakeRepo + 样本行 + 表单）
import type { ImportBatchSummary } from "../../src/modules/timesheet/import/dto/import.dto.js";
import type { WorkerRef } from "../../src/modules/timesheet/import/worker-resolve.js";
import {
  AttendanceService,
} from "../../src/modules/recon/attendance/attendance.service.js";
import type {
  AttendanceRepository,
  AttendanceImportedInput,
  AttendanceRejectedInput,
} from "../../src/modules/recon/attendance/attendance.repository.js";
import {
  AttendanceImportFormDto,
  type AttendanceImportFormDto as AttendanceForm,
} from "../../src/modules/recon/attendance/dto/attendance.dto.js";
import { SUPPLIER_ID } from "./w3-import-fixtures.js";

export const AT_HEADER = ["姓名", "身份证号", "工作日期", "班次", "工时"];

export const AT_CLEAN_ROWS: ReadonlyArray<ReadonlyArray<string | number | null>> = [
  AT_HEADER,
  ["张三", "110101199001011234", "2026-01-05", "白班", 8],
  ["王五", "110101199001015678", "2026-01-06", "夜班", "7.5"],
];

export function attendanceForm(over: Record<string, string> = {}): AttendanceForm {
  return AttendanceImportFormDto.parse({ supplierId: SUPPLIER_ID, period: "2026-01", ...over });
}

/** 内存仓库：签名与 AttendanceRepository 一致（只记录，不碰 DB）。 */
export class FakeAttendanceRepo {
  supplierOk = true;
  workers: WorkerRef[] = [];
  batches: ImportBatchSummary[] = [];
  savedRejected: AttendanceRejectedInput[] = [];
  savedImported: AttendanceImportedInput[] = [];
  private seq = 0;
  private readonly shaByBatch = new Map<string, string>();

  supplierExists(): Promise<boolean> {
    return Promise.resolve(this.supplierOk);
  }

  listWorkers(): Promise<WorkerRef[]> {
    return Promise.resolve(this.workers);
  }

  findBatchBySha(sha: string): Promise<ImportBatchSummary | null> {
    return Promise.resolve(this.batches.find((b) => this.shaByBatch.get(b.batchId) === sha) ?? null);
  }

  findImportedBatch(supplierId: string, period: string): Promise<ImportBatchSummary | null> {
    const hit = this.batches.find((b) => b.status === "IMPORTED" && b.supplierId === supplierId && b.period === period);
    return Promise.resolve(hit ?? null);
  }

  saveRejectedBatch(input: AttendanceRejectedInput): Promise<ImportBatchSummary> {
    const batchId = `att-${String(++this.seq)}`;
    const summary: ImportBatchSummary = {
      batchId,
      status: "REJECTED",
      period: input.period,
      supplierId: input.supplierId,
      totalRows: input.totalRows,
      importedRows: 0,
      ignoredRows: input.ignoredRows,
      errorRows: input.errorRows,
      errors: input.errors,
    };
    this.savedRejected.push(input);
    this.batches.push(summary);
    this.shaByBatch.set(batchId, input.fileSha256);
    return Promise.resolve(summary);
  }

  saveImportedBatch(input: AttendanceImportedInput): Promise<ImportBatchSummary> {
    const batchId = `att-${String(++this.seq)}`;
    const summary: ImportBatchSummary = {
      batchId,
      status: "IMPORTED",
      period: input.period,
      supplierId: input.supplierId,
      totalRows: input.totalRows,
      importedRows: input.rows.length,
      ignoredRows: input.ignoredRows,
      errorRows: 0,
      errors: [],
    };
    this.savedImported.push(input);
    this.batches.push(summary);
    this.shaByBatch.set(batchId, input.fileSha256);
    return Promise.resolve(summary);
  }
}

export function makeAttendanceService(): { service: AttendanceService; repo: FakeAttendanceRepo } {
  const repo = new FakeAttendanceRepo();
  return { service: new AttendanceService(repo as unknown as AttendanceRepository), repo };
}
