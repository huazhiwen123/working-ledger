// apps/api/src/modules/recon/attendance/attendance.repository.ts —— 考勤导入仓储（只本模块 import）
// 一切读写经 PrismaService.withTenant（事务级 app.tenant_id + RLS 第二道兜底）；import_batch.kind = 'ATTENDANCE'。
import { Inject, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../../common/prisma.service.js";
import type { ImportBatchSummary } from "../../timesheet/import/dto/import.dto.js";
import type { ImportRowErrorCode } from "../../timesheet/import/import-errors.js";
import type { ImportRowError } from "../../timesheet/import/row-rules.js";
import type { WorkerRef } from "../../timesheet/import/worker-resolve.js";
import type { AttendanceColumnMapping } from "./attendance-template.js";

export type { WorkerRef };

export interface AttendanceBatchBaseInput {
  tenantId: string;
  supplierId: string;
  period: string;
  fileName: string;
  fileSha256: string;
  mapping: AttendanceColumnMapping;
  totalRows: number;
  ignoredRows: number;
  createdBy: string;
}

export interface AttendanceRejectedInput extends AttendanceBatchBaseInput {
  errorRows: number;
  errors: ImportRowError[];
}

export interface AttendanceRowInput {
  workerId: string | null;
  piiIndex: string | null;
  nameMasked: string;
  idLast4: string | null;
  workDate: string;
  shiftCode: string;
  hoursHalfStep: number;
}

export interface AttendanceImportedInput extends AttendanceBatchBaseInput {
  rows: AttendanceRowInput[];
}

type BatchWithErrors = Prisma.import_batchGetPayload<{ include: { errors: true } }>;

const ERRORS_ORDER = { orderBy: [{ row_no: "asc" as const }, { id: "asc" as const }] };
const KIND = "ATTENDANCE";

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

function toRowError(e: BatchWithErrors["errors"][number]): ImportRowError {
  const out: ImportRowError = {
    row: e.row_no,
    column: e.column_letter,
    columnKey: e.column_key,
    code: e.error_code as ImportRowErrorCode,
    message: e.message,
  };
  if (e.raw_value !== null) out.rawValue = e.raw_value;
  return out;
}

function toSummary(batch: BatchWithErrors): ImportBatchSummary {
  return {
    batchId: batch.id,
    status: batch.status,
    period: batch.period,
    supplierId: batch.supplier_id,
    totalRows: batch.total_rows,
    importedRows: batch.imported_rows,
    ignoredRows: batch.ignored_rows,
    errorRows: batch.error_rows,
    errors: batch.errors.map(toRowError),
  };
}

function batchData(
  input: AttendanceBatchBaseInput,
  status: "IMPORTED" | "REJECTED",
  importedRows: number,
  errorRows: number,
): Prisma.import_batchUncheckedCreateInput {
  return {
    tenant_id: input.tenantId,
    supplier_id: input.supplierId,
    period: input.period,
    kind: KIND,
    file_name: input.fileName,
    file_sha256: input.fileSha256,
    mapping: input.mapping as unknown as Prisma.InputJsonValue,
    status,
    total_rows: input.totalRows,
    imported_rows: importedRows,
    ignored_rows: input.ignoredRows,
    error_rows: errorRows,
    created_by: input.createdBy,
  };
}

function dateOf(workDate: string): Date {
  return new Date(`${workDate}T00:00:00.000Z`);
}

@Injectable()
export class AttendanceRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async supplierExists(supplierId: string, tenantId: string): Promise<boolean> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.supplier.findFirst({ where: { id: supplierId, tenant_id: tenantId }, select: { id: true } });
      return row !== null;
    });
  }

  async findBatchBySha(fileSha256: string, tenantId: string): Promise<ImportBatchSummary | null> {
    return this.prisma.withTenant(async (tx) => {
      const batch = await tx.import_batch.findFirst({
        where: { tenant_id: tenantId, kind: KIND, file_sha256: fileSha256 },
        include: { errors: ERRORS_ORDER },
      });
      return batch === null ? null : toSummary(batch);
    });
  }

  async findImportedBatch(supplierId: string, period: string, tenantId: string): Promise<ImportBatchSummary | null> {
    return this.prisma.withTenant(async (tx) => {
      const batch = await tx.import_batch.findFirst({
        where: { tenant_id: tenantId, supplier_id: supplierId, period, kind: KIND, status: "IMPORTED" },
        include: { errors: ERRORS_ORDER },
      });
      return batch === null ? null : toSummary(batch);
    });
  }

  async listWorkers(supplierId: string, tenantId: string): Promise<WorkerRef[]> {
    return this.prisma.withTenant((tx) =>
      tx.worker.findMany({
        where: { tenant_id: tenantId, supplier_id: supplierId },
        select: { id: true, pii_index: true, name_masked: true, id_last4: true },
      }),
    );
  }

  /** 写 REJECTED 批次 + 错误行明细；同文件并发重传（P2002）返回 null。 */
  async saveRejectedBatch(input: AttendanceRejectedInput): Promise<ImportBatchSummary | null> {
    try {
      return await this.prisma.withTenant(async (tx) => {
        const batch = await tx.import_batch.create({ data: batchData(input, "REJECTED", 0, input.errorRows) });
        if (input.errors.length > 0) {
          await tx.import_row_error.createMany({
            data: input.errors.map((e) => ({
              tenant_id: input.tenantId,
              batch_id: batch.id,
              row_no: e.row,
              column_letter: e.column,
              column_key: e.columnKey,
              error_code: e.code,
              raw_value: e.rawValue ?? null,
              message: e.message.slice(0, 200),
            })),
          });
        }
        return {
          batchId: batch.id,
          status: "REJECTED" as const,
          period: batch.period,
          supplierId: batch.supplier_id,
          totalRows: batch.total_rows,
          importedRows: 0,
          ignoredRows: batch.ignored_rows,
          errorRows: batch.error_rows,
          errors: input.errors,
        };
      });
    } catch (e) {
      if (isUniqueViolation(e)) return null;
      throw e;
    }
  }

  /** 单事务：写 IMPORTED 批次 → 新工人建档 → 覆盖写 attendance_record（同人同日唯一）；唯一冲突（P2002）返回 null。 */
  async saveImportedBatch(input: AttendanceImportedInput): Promise<ImportBatchSummary | null> {
    try {
      return await this.prisma.withTenant(async (tx) => {
        const batch = await tx.import_batch.create({
          data: batchData(input, "IMPORTED", input.rows.length, 0),
        });
        const created = await this.createWorkers(tx, input);
        const records = input.rows.map((row) => this.toRecord(row, input, created));
        if (records.length > 0) {
          await tx.attendance_record.deleteMany({
            where: {
              tenant_id: input.tenantId,
              OR: records.map((r) => ({ worker_id: r.worker_id, work_date: r.work_date })),
            },
          });
          await tx.attendance_record.createMany({ data: records });
        }
        return {
          batchId: batch.id,
          status: "IMPORTED" as const,
          period: batch.period,
          supplierId: batch.supplier_id,
          totalRows: batch.total_rows,
          importedRows: input.rows.length,
          ignoredRows: batch.ignored_rows,
          errorRows: 0,
          errors: [],
        };
      });
    } catch (e) {
      if (isUniqueViolation(e)) return null;
      throw e;
    }
  }

  private async createWorkers(tx: Prisma.TransactionClient, input: AttendanceImportedInput): Promise<Map<string, string>> {
    const created = new Map<string, string>();
    for (const row of input.rows) {
      if (row.workerId !== null || row.piiIndex === null || created.has(row.piiIndex)) continue;
      const worker = await tx.worker.create({
        data: {
          tenant_id: input.tenantId,
          supplier_id: input.supplierId,
          pii_index: row.piiIndex,
          name_masked: row.nameMasked,
          id_last4: row.idLast4 ?? "",
        },
        select: { id: true },
      });
      created.set(row.piiIndex, worker.id);
    }
    return created;
  }

  private toRecord(
    row: AttendanceRowInput,
    input: AttendanceImportedInput,
    created: ReadonlyMap<string, string>,
  ): Prisma.attendance_recordCreateManyInput {
    const workerId = row.workerId ?? (row.piiIndex === null ? undefined : created.get(row.piiIndex));
    if (workerId === undefined) throw new Error("ATTENDANCE_WORKER_UNRESOLVED_IN_SAVE");
    return {
      tenant_id: input.tenantId,
      worker_id: workerId,
      work_date: dateOf(row.workDate),
      shift_code: row.shiftCode,
      hours_half_step: row.hoursHalfStep,
    };
  }
}
