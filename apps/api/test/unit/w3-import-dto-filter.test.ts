// apps/api/test/unit/w3-import-dto-filter.test.ts —— W3 导入 DTO / 异常过滤器 detail / 预览格式化 / 工人匹配计划（P9）
import type { ArgumentsHost } from "@nestjs/common";
import { PayloadTooLargeException } from "@nestjs/common";
import { AppError, PermCode, ROLE_PERMS, RoleCode } from "@wl/shared";
import { beforeAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { AppExceptionFilter } from "../../src/common/exception.filter.js";
import { ImportBatchIdDto, ImportPreviewFormDto, ImportSubmitFormDto } from "../../src/modules/timesheet/import/dto/import.dto.js";
import { buildSampleRows, describeSheet, formatCents, formatHoursHalfStep } from "../../src/modules/timesheet/import/preview-format.js";
import type { NormalizedImportRow } from "../../src/modules/timesheet/import/row-rules.js";
import type { ColumnMapping } from "../../src/modules/timesheet/import/template.js";
import { planWorkerAssignment, type WorkerRef } from "../../src/modules/timesheet/import/worker-resolve.js";
import type { XlsxSheet } from "../../src/modules/timesheet/import/xlsx-reader.js";
import { installTestEnv } from "./test-env.js";

const SUPPLIER_ID = "33333333-3333-4333-8333-333333333333";

function runFilter(exception: unknown): { status: number; body: Record<string, unknown> } {
  let captured = { status: 0, body: {} as Record<string, unknown> };
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({
        status(code: number) {
          captured = { status: code, body: {} };
          return {
            json(body: Record<string, unknown>) {
              captured = { status: code, body };
            },
          };
        },
      }),
    }),
  };
  new AppExceptionFilter().catch(exception, host as unknown as ArgumentsHost);
  return captured;
}

describe("W3 异常过滤器：受控 detail 外泄", () => {
  it("AppError 带 detail 时输出 detail；不带时不输出 detail 字段", () => {
    const withDetail = runFilter(new AppError("VALIDATION_FAILED", 422, { reason: "FILE_TOO_LARGE" }));
    expect(withDetail.status).toBe(422);
    expect(withDetail.body).toEqual({ ok: false, code: "VALIDATION_FAILED", detail: { reason: "FILE_TOO_LARGE" } });
    const plain = runFilter(new AppError("RESOURCE_NOT_FOUND", 404));
    expect(plain.body).toEqual({ ok: false, code: "RESOURCE_NOT_FOUND" });
  });

  it("ZodError → 422 VALIDATION_FAILED + detail.field / message（不含输入原值）", () => {
    let err: unknown;
    try {
      ImportSubmitFormDto.parse({ supplierId: SUPPLIER_ID, period: "2026-01", rateCents: "abc" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ZodError);
    const res = runFilter(err);
    expect(res.status).toBe(422);
    expect(res.body["code"]).toBe("VALIDATION_FAILED");
    expect(res.body["detail"]).toMatchObject({ field: "rateCents" });
    expect(JSON.stringify(res.body)).not.toContain("abc");
  });

  it("multer 413 → 422 FILE_TOO_LARGE；未知异常 → 500 且不外泄堆栈", () => {
    const tooLarge = runFilter(new PayloadTooLargeException());
    expect(tooLarge.status).toBe(422);
    expect(tooLarge.body).toMatchObject({ ok: false, code: "VALIDATION_FAILED", detail: { reason: "FILE_TOO_LARGE" } });
    const unknown = runFilter(new Error("secret stack detail"));
    expect(unknown.status).toBe(500);
    expect(unknown.body).toEqual({ ok: false, code: "INTERNAL_ERROR" });
  });
});

describe("W3 导入 DTO（multipart 字符串字段）", () => {
  it("preview / submit 表单解析：mapping JSON 字符串 → 对象；rateCents 字符串 → 整数分", () => {
    const preview = ImportPreviewFormDto.parse({
      supplierId: SUPPLIER_ID,
      period: "2026-01",
      sheet: "1月工时",
      mapping: '{"hours":"D","workDate":"C"}',
    });
    expect(preview.mapping).toEqual({ hours: "D", workDate: "C" });
    expect(preview.sheet).toBe("1月工时");
    const submit = ImportSubmitFormDto.parse({ supplierId: SUPPLIER_ID, period: "2026-01", rateCents: "2200" });
    expect(submit.rateCents).toBe(2200);
    expect(submit.mapping).toBeUndefined();
  });

  it("拒绝非法账期 / 单价 / 供应商 / mapping JSON / 批次 id", () => {
    const base = { supplierId: SUPPLIER_ID, period: "2026-01", rateCents: "2200" };
    expect(ImportSubmitFormDto.safeParse({ ...base, period: "2026-13" }).success).toBe(false);
    expect(ImportSubmitFormDto.safeParse({ ...base, period: "202601" }).success).toBe(false);
    for (const bad of ["0", "1000001", "abc", "", "22.5"]) {
      expect(ImportSubmitFormDto.safeParse({ ...base, rateCents: bad }).success).toBe(false);
    }
    expect(ImportSubmitFormDto.safeParse({ ...base, supplierId: "not-uuid" }).success).toBe(false);
    expect(ImportPreviewFormDto.safeParse({ supplierId: SUPPLIER_ID, period: "2026-01", mapping: "{bad" }).success).toBe(false);
    expect(ImportPreviewFormDto.safeParse({ supplierId: SUPPLIER_ID, period: "2026-01", mapping: "[1,2]" }).success).toBe(false);
    expect(ImportBatchIdDto.safeParse({ batchId: SUPPLIER_ID }).success).toBe(true);
    expect(ImportBatchIdDto.safeParse({ batchId: "x" }).success).toBe(false);
  });

  it("权限码 timesheet.import 授予 factory_admin / operator / supplier，individual 不授予", () => {
    expect(PermCode.TIMESHEET_IMPORT).toBe("timesheet.import");
    expect(ROLE_PERMS[RoleCode.FACTORY_ADMIN]).toContain(PermCode.TIMESHEET_IMPORT);
    expect(ROLE_PERMS[RoleCode.OPERATOR]).toContain(PermCode.TIMESHEET_IMPORT);
    expect(ROLE_PERMS[RoleCode.SUPPLIER]).toContain(PermCode.TIMESHEET_IMPORT);
    expect(ROLE_PERMS[RoleCode.INDIVIDUAL]).not.toContain(PermCode.TIMESHEET_IMPORT);
  });
});

describe("W3 预览格式化", () => {
  const MAPPING: ColumnMapping = {
    name: { column: "A", header: "姓名" },
    idNo: { column: "B", header: "身份证号" },
    workDate: { column: "C", header: "日期" },
    hours: { column: "D", header: "工时" },
    rate: { column: "E", header: "单价" },
  };

  it("金额与工时展示：去掉无意义小数位", () => {
    expect(formatCents(2200)).toBe("22");
    expect(formatCents(2250)).toBe("22.5");
    expect(formatCents(2205)).toBe("22.05");
    expect(formatCents(0)).toBe("0");
    expect(formatHoursHalfStep(16)).toBe("8");
    expect(formatHoursHalfStep(15)).toBe("7.5");
    expect(formatHoursHalfStep(17)).toBe("8.5");
  });

  it("describeSheet：表头行（1-based）与自动映射；无表头 sheet 返回 null", () => {
    const withHeader: XlsxSheet = { name: "S1", rows: [["标题"], ["姓名", "工时"], ["张三", 8]] };
    expect(describeSheet(withHeader)).toEqual({
      name: "S1",
      headerRow: 2,
      mapping: { name: { column: "A", header: "姓名" }, hours: { column: "B", header: "工时" } },
      matchedCount: 2,
    });
    const noHeader: XlsxSheet = { name: "说明", rows: [["本文件为合成样本"]] };
    expect(describeSheet(noHeader)).toEqual({ name: "说明", headerRow: null, mapping: {}, matchedCount: 0 });
  });

  it("buildSampleRows：身份证只给掩码、日期/工时/单价归一、空值省略、忽略行跳过", () => {
    const rows = [
      { row: 2, cells: ["张三", "110101199001011234", "2026/1/5", "8小时", "22元"] },
      { row: 3, cells: [null, null, null, null, null] },
      { row: 4, cells: ["李四", null, "2026-01-06", 7.5, null] },
    ];
    const samples = buildSampleRows(rows, MAPPING, "2026-01");
    expect(samples).toEqual([
      { row: 2, values: { name: "张三", idNo: "********1234", workDate: "2026-01-05", hours: "8", rate: "22" } },
      { row: 4, values: { name: "李四", workDate: "2026-01-06", hours: "7.5" } },
    ]);
    expect(JSON.stringify(samples)).not.toContain("110101199001011234");
  });
});

const WORKER_MAPPING: ColumnMapping = {
  name: { column: "A", header: "姓名" },
  idNo: { column: "B", header: "身份证号" },
  workDate: { column: "C", header: "日期" },
  hours: { column: "D", header: "工时" },
};
const WORKERS: WorkerRef[] = [
  { id: "w1", pii_index: "pii-a", name_masked: "张*", id_last4: "1234" },
  { id: "w2", pii_index: "pii-b", name_masked: "李*", id_last4: "5678" },
  { id: "w3", pii_index: "pii-c", name_masked: "李*", id_last4: "9999" },
];

function workerRow(workerKey: string, idLast4: string | null = "1234"): NormalizedImportRow {
  return {
    row: 2,
    name: "张三",
    nameMasked: "张*",
    idLast4,
    workerKey,
    workDate: "2026-01-05",
    hoursHalfStep: 16,
    rateCents: 2200,
    amountCents: 17600,
  };
}

describe("W3 工人匹配计划", () => {
  beforeAll(installTestEnv);

  it("有身份证：盲索引命中直接归属；未命中待自动建档（piiIndex 非空）", () => {
    const hit = planWorkerAssignment([workerRow("id:pii-a")], WORKERS, WORKER_MAPPING);
    expect(hit.errors).toEqual([]);
    expect(hit.rows[0]).toMatchObject({ workerId: "w1", piiIndex: null });
    const miss = planWorkerAssignment([workerRow("id:pii-new")], WORKERS, WORKER_MAPPING);
    expect(miss.errors).toEqual([]);
    expect(miss.rows[0]).toMatchObject({ workerId: null, piiIndex: "pii-new" });
  });

  it("无身份证：姓名掩码唯一命中放行；0 命中 WORKER_UNRESOLVED；多命中 WORKER_AMBIGUOUS", () => {
    const unique = planWorkerAssignment([workerRow("name:张*")], WORKERS, WORKER_MAPPING);
    expect(unique.rows[0]).toMatchObject({ workerId: "w1", piiIndex: null });
    const none = planWorkerAssignment([workerRow("name:王*", null)], WORKERS, WORKER_MAPPING);
    expect(none.rows).toEqual([]);
    expect(none.errors).toEqual([
      { row: 2, column: "B", columnKey: "idNo", code: "WORKER_UNRESOLVED", message: "未匹配到已建档工人，请补充身份证号" },
    ]);
    const ambiguous = planWorkerAssignment([workerRow("name:李*", null)], WORKERS, WORKER_MAPPING);
    expect(ambiguous.errors[0]).toMatchObject({ code: "WORKER_AMBIGUOUS", column: "B", columnKey: "idNo" });
  });

  it("未映射身份证列时错误定位 column=null、columnKey=idNo", () => {
    const mapping: ColumnMapping = {
      name: WORKER_MAPPING.name,
      workDate: WORKER_MAPPING.workDate,
      hours: WORKER_MAPPING.hours,
    };
    const plan = planWorkerAssignment([workerRow("name:王*", null)], WORKERS, mapping);
    expect(plan.errors[0]).toMatchObject({ row: 2, column: null, columnKey: "idNo", code: "WORKER_UNRESOLVED" });
  });
});
