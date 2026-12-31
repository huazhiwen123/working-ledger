// apps/api/test/unit/w3-import-submit.test.ts —— W3 导入提交编排（import：整批原子 / 幂等 / 批次查询 / 模板）
// 用内存 FakeRepo 验证编排逻辑（不碰 DB）；真实 PG 落库与 RLS 用例见步骤 5（apps/api/test/rls/w3-import.test.ts）。
import { beforeAll, describe, expect, it } from "vitest";
import type { ImportBatchSummary } from "../../src/modules/timesheet/import/dto/import.dto.js";
import {
  CLEAN_MAPPING,
  CLEAN_ROWS,
  SUPPLIER_ID,
  USER_ID,
  buildXlsx,
  caught,
  makeService,
  run,
  submitForm,
  upload,
  uploadBuffer,
} from "./w3-import-fixtures.js";
import { installTestEnv } from "./test-env.js";

const A_MAPPING = {
  name: { column: "A", header: "姓名" },
  idNo: { column: "B", header: "身份证号" },
  workDate: { column: "C", header: "日期" },
  hours: { column: "D", header: "工时" },
  rate: { column: "E", header: "单价" },
  remark: { column: "F", header: "备注" },
};

beforeAll(installTestEnv);

describe("W3 import 错误批次：整批原子、0 行入库、错误定位到列", () => {
  it("A：行级错误 → REJECTED 批次留痕、mapping 快照、未调用入库", async () => {
    const { service, repo } = makeService();
    const res = await run(() => service.import(upload("synthetic-factory-a.xlsx"), submitForm()));
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("expected fail");
    expect(res.code).toBe("IMPORT_ROW_INVALID");
    const detail = res.detail as ImportBatchSummary;
    expect(detail.status).toBe("REJECTED");
    expect([detail.totalRows, detail.importedRows, detail.ignoredRows, detail.errorRows]).toEqual([11, 0, 3, 3]);
    expect(detail.errors.map((e) => [e.row, e.column, e.columnKey, e.code])).toEqual([
      [7, "C", "workDate", "DUPLICATE_ROW"],
      [8, "D", "hours", "HOURS_REQUIRED"],
      [9, "D", "hours", "HOURS_RANGE"],
    ]);
    expect(detail.errors[0]?.message).toBe("与第 4 行重复");
    expect(detail.errors[2]?.rawValue).toBe("-2");
    expect(repo.savedImported).toHaveLength(0);
    expect(repo.savedRejected).toHaveLength(1);
    expect(repo.savedRejected[0]?.mapping).toEqual(A_MAPPING);
  });

  it("C 未预置工人：REJECTED，无身份证列错误定位 column=null、columnKey=idNo", async () => {
    const { service, repo } = makeService();
    const res = await run(() => service.import(upload("synthetic-factory-c.xlsx"), submitForm()));
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("expected fail");
    const detail = res.detail as ImportBatchSummary;
    expect([detail.importedRows, detail.errorRows]).toEqual([0, 8]);
    expect(detail.errors.find((e) => e.row === 2)).toMatchObject({
      row: 2,
      column: null,
      columnKey: "idNo",
      code: "WORKER_UNRESOLVED",
    });
    expect(repo.savedImported).toHaveLength(0);
  });
});

describe("W3 import 成功路径：IMPORTED、工人待自动建档、金额按 D10", () => {
  it("干净文件：行数、盲索引、默认单价兜底、mapping 与创建人留痕", async () => {
    const { service, repo } = makeService();
    const res = await run(() => service.import(uploadBuffer("clean.xlsx", buildXlsx(CLEAN_ROWS)), submitForm()));
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.status).toBe("IMPORTED");
    expect([res.data.importedRows, res.data.ignoredRows, res.data.errorRows]).toEqual([2, 0, 0]);
    expect(res.data.errors).toEqual([]);
    const saved = repo.savedImported[0];
    if (saved === undefined) throw new Error("expected saved batch");
    expect(saved.mapping).toEqual(CLEAN_MAPPING);
    expect(saved.fileName).toBe("clean.xlsx");
    expect(saved.createdBy).toBe(USER_ID);
    expect(saved.rows).toHaveLength(2);
    expect(saved.rows[0]).toMatchObject({
      workerId: null,
      nameMasked: "张*",
      idLast4: "1234",
      workDate: "2026-01-05",
      hoursHalfStep: 16,
      rateCents: 2200,
      amountCents: 17600,
    });
    expect(saved.rows[0]?.piiIndex).toMatch(/^[0-9a-f]{64}$/);
    expect(saved.rows[1]).toMatchObject({
      workerId: null,
      nameMasked: "王*",
      idLast4: "5678",
      workDate: "2026-01-06",
      hoursHalfStep: 15,
      rateCents: 2200,
      amountCents: 16500,
    });
  });
});

describe("W3 import 幂等：同文件 / 同账期 IMPORTED 均返回原批次", () => {
  it("同文件重传 → DUPLICATE_IMPORT 返回原批次（不再落库）", async () => {
    const { service, repo } = makeService();
    const buffer = buildXlsx(CLEAN_ROWS);
    const first = await run(() => service.import(uploadBuffer("clean.xlsx", buffer), submitForm()));
    if (!first.ok) throw new Error("expected ok");
    const again = await run(() => service.import(uploadBuffer("clean.xlsx", buffer), submitForm()));
    expect(again.ok).toBe(false);
    if (again.ok) throw new Error("expected fail");
    expect(again.code).toBe("DUPLICATE_IMPORT");
    expect((again.detail as ImportBatchSummary).batchId).toBe(first.data.batchId);
    expect(repo.savedImported).toHaveLength(1);
  });

  it("同供应商同账期已有 IMPORTED 批次（不同文件）→ DUPLICATE_IMPORT 返回原批次", async () => {
    const { service, repo } = makeService();
    repo.batches.push({
      batchId: "existing-batch",
      status: "IMPORTED",
      period: "2026-01",
      supplierId: SUPPLIER_ID,
      totalRows: 1,
      importedRows: 1,
      ignoredRows: 0,
      errorRows: 0,
      errors: [],
    });
    const res = await run(() => service.import(uploadBuffer("clean.xlsx", buildXlsx(CLEAN_ROWS)), submitForm()));
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("expected fail");
    expect(res.code).toBe("DUPLICATE_IMPORT");
    expect((res.detail as ImportBatchSummary).batchId).toBe("existing-batch");
    expect(repo.savedImported).toHaveLength(0);
  });
});

describe("W3 import 边界：空模板、模板下发、批次查询与供应商越权", () => {
  it("空模板（仅表头）→ 422 NO_DATA_ROWS；模板可下发；批次查询 200 / 404", async () => {
    const { service } = makeService();
    const template = service.getTemplate();
    expect(template.subarray(0, 2).toString("latin1")).toBe("PK");
    const empty = await caught(run(() => service.import(uploadBuffer("template.xlsx", template), submitForm())));
    expect(empty.httpStatus).toBe(422);
    expect(empty.detail).toMatchObject({ reason: "NO_DATA_ROWS" });

    const okRes = await run(() => service.import(uploadBuffer("clean.xlsx", buildXlsx(CLEAN_ROWS)), submitForm()));
    if (!okRes.ok) throw new Error("expected ok");
    const got = await run(() => service.getBatch(okRes.data.batchId));
    expect(got.batchId).toBe(okRes.data.batchId);
    const missing = await caught(run(() => service.getBatch("99999999-9999-4999-8999-999999999999")));
    expect(missing.code).toBe("RESOURCE_NOT_FOUND");
  });

  it("供应商不属于本租户 → 404 RESOURCE_NOT_FOUND（不解析文件）", async () => {
    const { service, repo } = makeService();
    repo.supplierOk = false;
    const err = await caught(run(() => service.import(upload("synthetic-factory-a.xlsx"), submitForm())));
    expect(err.code).toBe("RESOURCE_NOT_FOUND");
    expect(err.httpStatus).toBe(404);
    expect(repo.savedRejected).toHaveLength(0);
  });
});
