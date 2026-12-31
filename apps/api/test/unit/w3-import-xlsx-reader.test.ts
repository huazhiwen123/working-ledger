// apps/api/test/unit/w3-import-xlsx-reader.test.ts —— W3 xlsx 读取包装（P9）
// 口径见 docs/W3工时导入设计方案.md §6.1 / §7 / §11 #6；只读本地 fixture 与模板，不碰 DB、不联网。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AppError } from "@wl/shared";
import { describe, expect, it } from "vitest";
import {
  MAX_XLSX_BYTES,
  MAX_XLSX_ROWS,
  assertRowLimit,
  hasZipMagic,
  isXlsxFileName,
  parseWorkbook,
  readUploadedWorkbook,
  validateUploadFile,
  type UploadedXlsx,
  type XlsxSheet,
} from "../../src/modules/timesheet/import/xlsx-reader.js";

function fixture(name: string): Buffer {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)));
}

function upload(originalname: string, buffer: Buffer, size = buffer.length): UploadedXlsx {
  return { originalname, buffer, size };
}

function caught(fn: () => unknown): AppError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    return e as AppError;
  }
  throw new Error("expected AppError");
}

function expectRejectReason(err: AppError, reason: string): void {
  expect(err.code).toBe("VALIDATION_FAILED");
  expect(err.httpStatus).toBe(422);
  expect(err.detail).toMatchObject({ reason });
}

function sheet(name: string, rowCount: number): XlsxSheet {
  return { name, rows: Array.from({ length: rowCount }, () => [null]) };
}

describe("W3 xlsx 读取：三份合成样本", () => {
  it("A：2 个 sheet；标题 / 空行 / 表头 / 合计 / 注释与数值、文本单元原样读出", async () => {
    const wb = await parseWorkbook(fixture("synthetic-factory-a.xlsx"));
    expect(wb.sheets.map((s) => [s.name, s.rows.length])).toEqual([
      ["1月工时", 14],
      ["说明", 1],
    ]);
    const rows = wb.sheets[0]?.rows ?? [];
    expect(rows[0]?.[0]).toBe("XX 工厂 2026年1月 工时汇总表");
    expect(rows[2]).toEqual(["姓名", "身份证号", "日期", "工时", "单价", "备注"]);
    expect(rows[3]).toEqual(["张三", "110101199001011234", "2026/1/5", 8, 22, null]);
    expect(rows[4]?.[3]).toBe("8.5");
    expect(rows[7]?.[3]).toBeNull();
    expect(rows[12]?.[0]).toBe("合计");
  });

  it("B：单 sheet 10 行；出勤列 × 与空姓名单元保持 null", async () => {
    const wb = await parseWorkbook(fixture("synthetic-factory-b.xlsx"));
    expect(wb.sheets.map((s) => [s.name, s.rows.length])).toEqual([["Sheet1", 10]]);
    const rows = wb.sheets[0]?.rows ?? [];
    expect(rows[0]).toEqual(["序号", "姓名", "身份证", "班组", "日期", "出勤", "小时", "备注"]);
    expect(rows[4]).toEqual([4, "林二", "320101199102020022", "二班", "2026-01-06", "×", 0, "请假"]);
    expect(rows[9]?.[1]).toBeNull();
  });

  it("C：单 sheet 10 行；紧凑日期与文本 8.0 保持字符串、7.5 为数值", async () => {
    const wb = await parseWorkbook(fixture("synthetic-factory-c.xlsx"));
    expect(wb.sheets.map((s) => [s.name, s.rows.length])).toEqual([["工时明细", 10]]);
    const rows = wb.sheets[0]?.rows ?? [];
    expect(rows[0]).toEqual(["姓名", "日期", "工时", "项目", "备注"]);
    expect(rows[1]?.[1]).toBe("20260111");
    expect(rows[3]?.[2]).toBe(7.5);
    expect(rows[6]?.[2]).toBe("8.0");
    expect(rows[9]).toEqual(["合计", null, 47.5, null, null]);
  });
});

describe("W3 xlsx 读取：模板与上传入口", () => {
  it("模板 v1：工时导入仅表头 1 行，填写说明 11 行", async () => {
    const buf = readFileSync(
      fileURLToPath(new URL("../../resources/templates/timesheet-import-v1.xlsx", import.meta.url)),
    );
    const wb = await readUploadedWorkbook(upload("timesheet-import-v1.xlsx", buf));
    expect(wb.sheets.map((s) => [s.name, s.rows.length])).toEqual([
      ["工时导入", 1],
      ["填写说明", 11],
    ]);
    expect(wb.sheets[0]?.rows[0]).toEqual(["姓名", "身份证号", "工作日期", "工时", "单价（元/小时）", "备注"]);
  });

  it("上传入口与 parseWorkbook 结果一致；大写的 .XLSX 扩展名允许", async () => {
    const buf = fixture("synthetic-factory-c.xlsx");
    const fromUpload = await readUploadedWorkbook(upload("SYNTHETIC.XLSX", buf));
    const fromParse = await parseWorkbook(buf);
    expect(fromUpload).toEqual(fromParse);
    expect(isXlsxFileName(" a.XLSX ")).toBe(true);
    expect(isXlsxFileName("a.xls")).toBe(false);
    expect(isXlsxFileName("a.xlsx.csv")).toBe(false);
  });
});

describe("W3 xlsx 读取：文件级校验", () => {
  it("未上传 / 扩展名不对 / 空文件 / 非 ZIP 魔数", () => {
    expectRejectReason(caught(() => validateUploadFile(undefined)), "FILE_REQUIRED");
    expectRejectReason(caught(() => validateUploadFile(upload("a.xls", Buffer.from("PK\u0003\u0004")))), "FILE_TYPE_INVALID");
    expectRejectReason(caught(() => validateUploadFile(upload("a.csv", Buffer.from("PK\u0003\u0004")))), "FILE_TYPE_INVALID");
    expectRejectReason(caught(() => validateUploadFile(upload("a.xlsx", Buffer.alloc(0)))), "FILE_EMPTY");
    expectRejectReason(caught(() => validateUploadFile(upload("a.xlsx", Buffer.from("not a zip")))), "FILE_MAGIC_INVALID");
  });

  it("5MB 上限：buffer 超限或 size 超限都拒绝，恰好 5MB 通过魔数校验", () => {
    const oversized = Buffer.alloc(MAX_XLSX_BYTES + 1);
    oversized[0] = 0x50;
    oversized[1] = 0x4b;
    expectRejectReason(caught(() => validateUploadFile(upload("a.xlsx", oversized))), "FILE_TOO_LARGE");
    expectRejectReason(
      caught(() => validateUploadFile(upload("a.xlsx", Buffer.from("PK\u0003\u0004"), MAX_XLSX_BYTES + 1))),
      "FILE_TOO_LARGE",
    );
    const exact = Buffer.alloc(MAX_XLSX_BYTES);
    exact[0] = 0x50;
    exact[1] = 0x4b;
    expect(validateUploadFile(upload("a.xlsx", exact)).size).toBe(MAX_XLSX_BYTES);
  });

  it("ZIP 魔数判定与损坏包解析失败 → 422 XLSX_PARSE_FAILED", async () => {
    expect(hasZipMagic(Buffer.from("PK\u0003\u0004"))).toBe(true);
    expect(hasZipMagic(Buffer.from("PK"))).toBe(false);
    expect(hasZipMagic(Buffer.from("XX\u0003\u0004"))).toBe(false);
    const err = await parseWorkbook(Buffer.from("PK\u0003\u0004not-a-real-zip")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expectRejectReason(err as AppError, "XLSX_PARSE_FAILED");
  });
});

describe("W3 xlsx 读取：行数上限", () => {
  it("总计 10,000 行允许；10,001 行拒绝；多 sheet 累加计数", () => {
    expect(() => {
      assertRowLimit([sheet("s1", MAX_XLSX_ROWS)]);
    }).not.toThrow();
    expectRejectReason(
      caught(() => {
        assertRowLimit([sheet("s1", MAX_XLSX_ROWS + 1)]);
      }),
      "TOO_MANY_ROWS",
    );
    expect(() => {
      assertRowLimit([sheet("s1", 5000), sheet("s2", 5000)]);
    }).not.toThrow();
    expectRejectReason(
      caught(() => {
        assertRowLimit([sheet("s1", 6000), sheet("s2", 4001)]);
      }),
      "TOO_MANY_ROWS",
    );
  });

  it("未上传时上传入口直接拒绝 FILE_REQUIRED", async () => {
    const err = await readUploadedWorkbook(undefined).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expectRejectReason(err as AppError, "FILE_REQUIRED");
  });
});
