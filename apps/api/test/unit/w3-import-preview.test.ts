// apps/api/test/unit/w3-import-preview.test.ts —— W3 导入预览编排（preview：三份合成样本 / 表头映射 / 错误定位）
// 用内存 FakeRepo 验证编排逻辑（不碰 DB）；真实 PG 落库与 RLS 用例见步骤 5（apps/api/test/rls/w3-import.test.ts）。
import { beforeAll, describe, expect, it } from "vitest";
import { caught, makeService, previewForm, run, upload, uploadBuffer, buildXlsx } from "./w3-import-fixtures.js";
import { installTestEnv } from "./test-env.js";

beforeAll(installTestEnv);

describe("W3 preview A：表头 r3、6 列映射、11 数据行 = 忽略 3 + 错误 3", () => {
  it("样本行身份证掩码、映射与统计口径", async () => {
    const { service } = makeService();
    const res = await run(() => service.preview(upload("synthetic-factory-a.xlsx"), previewForm()));
    expect(res.selectedSheet).toBe("1月工时");
    expect(res.headerRow).toBe(3);
    expect(res.sheets.map((s) => [s.name, s.headerRow, s.matchedCount])).toEqual([
      ["1月工时", 3, 6],
      ["说明", null, 0],
    ]);
    expect(res.mapping.workDate).toEqual({ column: "C", header: "日期" });
    expect(res.unmappedColumns).toEqual([]);
    expect(res.missingRequired).toEqual([]);
    expect([res.totalRows, res.ignoredRows, res.errorRows]).toEqual([11, 3, 3]);
    expect(res.sampleRows[0]).toEqual({
      row: 4,
      values: { name: "张三", idNo: "********1234", workDate: "2026-01-05", hours: "8", rate: "22" },
    });
    expect(JSON.stringify(res)).not.toContain("110101199001011234");
  });
});

describe("W3 preview B：默认第一个 sheet、出勤列映射、未映射 2 列", () => {
  it("9 数据行 = 忽略 1 + 错误 3", async () => {
    const { service } = makeService();
    const res = await run(() => service.preview(upload("synthetic-factory-b.xlsx"), previewForm()));
    expect(res.selectedSheet).toBe("Sheet1");
    expect(res.headerRow).toBe(1);
    expect(res.mapping).toMatchObject({
      name: { column: "B", header: "姓名" },
      idNo: { column: "C", header: "身份证" },
      workDate: { column: "E", header: "日期" },
      attendance: { column: "F", header: "出勤" },
      hours: { column: "G", header: "小时" },
      remark: { column: "H", header: "备注" },
    });
    expect(res.unmappedColumns).toEqual([
      { column: "A", header: "序号" },
      { column: "D", header: "班组" },
    ]);
    expect([res.totalRows, res.ignoredRows, res.errorRows]).toEqual([9, 1, 3]);
  });
});

describe("W3 preview C：无身份证列不报列级错", () => {
  it("预置工人错误 1 行，未预置工人 8 行未匹配", async () => {
    const { service, repo } = makeService();
    repo.workers = ["吴*", "郑*", "冯*", "褚*"].map((m, i) => ({
      id: `w${String(i)}`,
      pii_index: `pii-${String(i)}`,
      name_masked: m,
      id_last4: "0000",
    }));
    const res = await run(() => service.preview(upload("synthetic-factory-c.xlsx"), previewForm()));
    expect(res.selectedSheet).toBe("工时明细");
    expect(res.mapping).toEqual({
      name: { column: "A", header: "姓名" },
      workDate: { column: "B", header: "日期" },
      hours: { column: "C", header: "工时" },
      remark: { column: "E", header: "备注" },
    });
    expect(res.unmappedColumns).toEqual([{ column: "D", header: "项目" }]);
    expect(res.missingRequired).toEqual([]);
    expect([res.totalRows, res.ignoredRows, res.errorRows]).toEqual([9, 1, 1]);

    repo.workers = [];
    const none = await run(() => service.preview(upload("synthetic-factory-c.xlsx"), previewForm()));
    expect(none.errorRows).toBe(8);
  });
});

describe("W3 preview 错误：缺表头 / 映射非法 / sheet 不存在 / 供应商越权", () => {
  it("缺表头 / 映射非法 / sheet 不存在：422 且 columnErrors 或 reason 可定位", async () => {
    const { service } = makeService();
    const noHeader = uploadBuffer("bad.xlsx", buildXlsx([["随便写写"], ["x"]]));
    const e1 = await caught(run(() => service.preview(noHeader, previewForm())));
    expect(e1.httpStatus).toBe(422);
    expect(e1.detail).toMatchObject({ columnErrors: [{ columnKey: null, code: "HEADER_NOT_FOUND" }] });

    const a = upload("synthetic-factory-a.xlsx");
    const e2 = await caught(run(() => service.preview(a, previewForm({ mapping: '{"hours":"Z"}' }))));
    expect(e2.detail).toMatchObject({ columnErrors: [{ code: "MAPPING_INVALID" }] });

    const e3 = await caught(run(() => service.preview(a, previewForm({ sheet: "不存在" }))));
    expect(e3.detail).toMatchObject({ reason: "SHEET_NOT_FOUND" });
  });

  it("供应商不属于本租户 → 404 RESOURCE_NOT_FOUND", async () => {
    const { service, repo } = makeService();
    repo.supplierOk = false;
    const err = await caught(run(() => service.preview(upload("synthetic-factory-a.xlsx"), previewForm())));
    expect(err.code).toBe("RESOURCE_NOT_FOUND");
    expect(err.httpStatus).toBe(404);
  });
});
