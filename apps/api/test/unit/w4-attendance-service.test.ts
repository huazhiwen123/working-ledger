// apps/api/test/unit/w4-attendance-service.test.ts —— W4 D9 考勤导入编排（预览 / 导入 / 幂等 / 模板 / 错误）
import { beforeAll, describe, expect, it } from "vitest";
import { blindIndex } from "../../src/common/pii.js";
import type { ImportBatchSummary } from "../../src/modules/timesheet/import/dto/import.dto.js";
import { SUPPLIER_ID, USER_ID, buildXlsx, caught, run, uploadBuffer } from "./w3-import-fixtures.js";
import {
  AT_CLEAN_ROWS,
  AT_HEADER,
  attendanceForm,
  makeAttendanceService,
} from "./w4-attendance-fixtures.js";
import { installTestEnv } from "./test-env.js";

beforeAll(installTestEnv);

function cleanUpload(): ReturnType<typeof uploadBuffer> {
  return uploadBuffer("att.xlsx", buildXlsx(AT_CLEAN_ROWS, "考勤导入"));
}

const AT_MAPPING = {
  name: { column: "A", header: "姓名" },
  idNo: { column: "B", header: "身份证号" },
  workDate: { column: "C", header: "工作日期" },
  shift: { column: "D", header: "班次" },
  hours: { column: "E", header: "工时" },
};

describe("W4 考勤预览：考勤列映射、样本身份证脱敏", () => {
  it("表头 r1、5 列映射、样本行给班次与工时展示值", async () => {
    const { service } = makeAttendanceService();
    const res = await run(() => service.preview(cleanUpload(), attendanceForm()));
    expect(res.selectedSheet).toBe("考勤导入");
    expect(res.headerRow).toBe(1);
    expect(res.mapping).toEqual(AT_MAPPING);
    expect(res.unmappedColumns).toEqual([]);
    expect(res.missingRequired).toEqual([]);
    expect([res.totalRows, res.ignoredRows, res.errorRows]).toEqual([2, 0, 0]);
    expect(res.sampleRows[0]).toEqual({
      row: 2,
      values: { name: "张三", idNo: "********1234", workDate: "2026-01-05", shift: "白班", hours: "8" },
    });
    expect(JSON.stringify(res)).not.toContain("110101199001011234");
  });

  it("缺表头 → 422 HEADER_NOT_FOUND；缺班次列 → 422 COLUMN_MISSING", async () => {
    const { service } = makeAttendanceService();
    const noHeader = await caught(
      run(() => service.preview(uploadBuffer("bad.xlsx", buildXlsx([["随便", "写点"]])), attendanceForm())),
    );
    expect(noHeader.httpStatus).toBe(422);
    expect(noHeader.detail).toMatchObject({ columnErrors: [{ code: "HEADER_NOT_FOUND" }] });

    const noShift = await caught(
      run(() =>
        service.preview(
          uploadBuffer("bad.xlsx", buildXlsx([["姓名", "工作日期", "工时"]])),
          attendanceForm(),
        ),
      ),
    );
    expect(noShift.detail).toMatchObject({ columnErrors: [{ columnKey: "shift", code: "COLUMN_MISSING" }] });
  });
});

describe("W4 考勤导入：IMPORTED 落库行与工人匹配", () => {
  it("干净文件 → IMPORTED，班次 / 半时步长 / 盲索引 / 留痕字段齐全", async () => {
    const { service, repo } = makeAttendanceService();
    const res = await run(() => service.import(cleanUpload(), attendanceForm()));
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("expected ok");
    expect(res.data).toMatchObject({ status: "IMPORTED", importedRows: 2, ignoredRows: 0, errorRows: 0 });
    const saved = repo.savedImported[0];
    if (saved === undefined) throw new Error("expected saved batch");
    expect(saved.mapping).toEqual(AT_MAPPING);
    expect(saved.fileName).toBe("att.xlsx");
    expect(saved.createdBy).toBe(USER_ID);
    expect(saved.rows).toHaveLength(2);
    expect(saved.rows[0]).toMatchObject({
      workerId: null,
      nameMasked: "张*",
      idLast4: "1234",
      workDate: "2026-01-05",
      shiftCode: "白班",
      hoursHalfStep: 16,
    });
    expect(saved.rows[0]?.piiIndex).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.rows[1]).toMatchObject({ shiftCode: "夜班", hoursHalfStep: 15 });
  });

  it("已有建档工人（盲索引命中）→ 直接挂 workerId，不再待建档", async () => {
    const { service, repo } = makeAttendanceService();
    const index = blindIndex({ supplierId: SUPPLIER_ID, idLast4: "1234", nameFirstChar: "张" });
    repo.workers = [{ id: "w-1", pii_index: index, name_masked: "张*", id_last4: "1234" }];
    const res = await run(() => service.import(cleanUpload(), attendanceForm()));
    if (!res.ok) throw new Error("expected ok");
    expect(repo.savedImported[0]?.rows[0]).toMatchObject({ workerId: "w-1", piiIndex: null });
    expect(repo.savedImported[0]?.rows[1]).toMatchObject({ workerId: null });
  });
});

describe("W4 考勤导入：REJECTED 整批原子与错误定位", () => {
  it("班次为空整批拒绝：0 行入库、错误定位 D 列 SHIFT_REQUIRED", async () => {
    const { service, repo } = makeAttendanceService();
    const rows = [AT_HEADER, ["张三", "110101199001011234", "2026-01-05", "", 8]];
    const res = await run(() => service.import(uploadBuffer("bad-att.xlsx", buildXlsx(rows)), attendanceForm()));
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("expected fail");
    expect(res.code).toBe("IMPORT_ROW_INVALID");
    const detail = res.detail as ImportBatchSummary;
    expect(detail).toMatchObject({ status: "REJECTED", importedRows: 0, errorRows: 1 });
    expect(detail.errors.map((e) => [e.row, e.column, e.columnKey, e.code])).toEqual([
      [2, "D", "shift", "SHIFT_REQUIRED"],
    ]);
    expect(repo.savedImported).toHaveLength(0);
    expect(repo.savedRejected).toHaveLength(1);
  });

  it("仅表头（无数据行）→ 422 NO_DATA_ROWS", async () => {
    const { service } = makeAttendanceService();
    const err = await caught(
      run(() => service.import(uploadBuffer("empty.xlsx", buildXlsx([AT_HEADER])), attendanceForm())),
    );
    expect(err.httpStatus).toBe(422);
    expect(err.detail).toMatchObject({ reason: "NO_DATA_ROWS" });
  });
});

describe("W4 考勤导入：幂等、模板下发与供应商越权", () => {
  it("同文件重传 → DUPLICATE_IMPORT 返回原批次；同账期已有 IMPORTED 批次同样命中", async () => {
    const { service, repo } = makeAttendanceService();
    const first = await run(() => service.import(cleanUpload(), attendanceForm()));
    if (!first.ok) throw new Error("expected ok");
    const again = await run(() => service.import(cleanUpload(), attendanceForm()));
    expect(again.ok).toBe(false);
    if (again.ok) throw new Error("expected fail");
    expect(again.code).toBe("DUPLICATE_IMPORT");
    expect((again.detail as ImportBatchSummary).batchId).toBe(first.data.batchId);
    expect(repo.savedImported).toHaveLength(1);
  });

  it("模板为有效 xlsx（PK 头）；供应商不属于本租户 → 404", async () => {
    const { service, repo } = makeAttendanceService();
    const template = service.getTemplate();
    expect(template.subarray(0, 2).toString("latin1")).toBe("PK");
    repo.supplierOk = false;
    const err = await caught(run(() => service.import(cleanUpload(), attendanceForm())));
    expect(err.code).toBe("RESOURCE_NOT_FOUND");
    expect(err.httpStatus).toBe(404);
    expect(repo.savedImported).toHaveLength(0);
  });
});
