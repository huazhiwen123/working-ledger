// apps/api/test/unit/w3-import-template.test.ts —— W3 模板与列映射纯函数（P9）
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import readXlsxFile from "read-excel-file/node";
import { describe, expect, it } from "vitest";
import { IMPORT_COLUMN_ERROR } from "../../src/modules/timesheet/import/import-errors.js";
import {
  columnIndex,
  columnLetter,
  detectMapping,
  findHeaderRow,
  headerScore,
  normalizeHeaderText,
  resolveMapping,
  type RawCell,
} from "../../src/modules/timesheet/import/template.js";

const HEADER_A: RawCell[] = ["姓名", "身份证号", "日期", "工时", "单价", "备注"];

describe("W3 表头归一化与列字母", () => {
  it("归一化：去括号单位、全角转半角、去空白、小写", () => {
    expect(normalizeHeaderText("单价（元/小时）")).toBe("单价");
    expect(normalizeHeaderText(" 姓\u3000名 ")).toBe("姓名");
    expect(normalizeHeaderText("ＡＢＣ")).toBe("abc");
    expect(normalizeHeaderText("出勤（√/×）")).toBe("出勤");
    expect(normalizeHeaderText(null)).toBe("");
  });

  it("列字母与序号互转", () => {
    expect(columnLetter(0)).toBe("A");
    expect(columnLetter(25)).toBe("Z");
    expect(columnLetter(26)).toBe("AA");
    expect(columnLetter(701)).toBe("ZZ");
    expect(columnLetter(702)).toBe("AAA");
    expect(columnIndex("aa")).toBe(26);
    expect(columnIndex("1")).toBeNull();
    expect(() => columnLetter(-1)).toThrow(RangeError);
  });
});

describe("W3 表头识别与自动映射", () => {
  it("跳过标题与空行，取命中最多且 ≥2 的行为表头", () => {
    const rows: RawCell[][] = [["XX 工厂 1 月工时汇总表"], [], HEADER_A];
    expect(findHeaderRow(rows)).toEqual({ rowIndex: 2, score: 6 });
    expect(headerScore(rows[0] ?? [])).toBe(0);
  });

  it("找不到表头（得分 <2）返回 null；同分取靠前", () => {
    expect(findHeaderRow([["姓名"], ["随便写写"]])).toBeNull();
    expect(findHeaderRow([["姓名", "日期", "工时"], ["姓名", "日期", "工时"]])).toEqual({ rowIndex: 0, score: 3 });
  });

  it("别名识别列映射，未命中列归入 unmappedColumns", () => {
    const header: RawCell[] = ["序号", "姓名", "身份证", "班组", "日期", "出勤", "小时", "备注"];
    const detection = detectMapping(header);
    expect(detection.matchedCount).toBe(6);
    expect(detection.mapping.name).toEqual({ column: "B", header: "姓名" });
    expect(detection.mapping.idNo?.column).toBe("C");
    expect(detection.mapping.workDate?.column).toBe("E");
    expect(detection.mapping.attendance?.column).toBe("F");
    expect(detection.mapping.hours?.column).toBe("G");
    expect(detection.unmappedColumns.map((c) => c.header)).toEqual(["序号", "班组"]);
  });
});

describe("W3 映射解析：显式覆盖与列级错误", () => {
  it("默认映射 6 列无错误；缺失必填列报 COLUMN_MISSING", () => {
    const ok = resolveMapping(HEADER_A);
    expect(ok.columnErrors).toEqual([]);
    expect(ok.missingRequired).toEqual([]);
    expect(ok.mapping.hours?.column).toBe("D");
    const bad = resolveMapping(["姓名", "备注"]);
    expect(bad.missingRequired).toEqual(["workDate", "hours"]);
    expect(bad.columnErrors.map((e) => [e.columnKey, e.code])).toEqual([
      ["workDate", IMPORT_COLUMN_ERROR.COLUMN_MISSING],
      ["hours", IMPORT_COLUMN_ERROR.COLUMN_MISSING],
    ]);
  });

  it("显式映射覆盖自动识别，原列转为未映射", () => {
    const header: RawCell[] = ["姓名", "身份证号", "日期", "工时", "单价", "备注", "入职日期"];
    const res = resolveMapping(header, { workDate: "G" });
    expect(res.mapping.workDate).toEqual({ column: "G", header: "入职日期" });
    expect(res.unmappedColumns.map((c) => c.column)).toEqual(["C"]);
    expect(res.columnErrors).toEqual([]);
  });

  it("显式映射非法列字母 / 不存在列 / 未知列键 → MAPPING_INVALID", () => {
    const badLetter = resolveMapping(HEADER_A, { hours: "1" });
    expect(badLetter.columnErrors[0]).toMatchObject({ columnKey: "hours", code: IMPORT_COLUMN_ERROR.MAPPING_INVALID });
    const missing = resolveMapping(HEADER_A, { hours: "Z" });
    expect(missing.columnErrors[0]).toMatchObject({ columnKey: "hours", code: IMPORT_COLUMN_ERROR.MAPPING_INVALID });
    const unknown = resolveMapping(HEADER_A, { foo: "A" });
    expect(unknown.columnErrors[0]).toMatchObject({ columnKey: "foo", code: IMPORT_COLUMN_ERROR.MAPPING_INVALID });
  });

  it("同一列映射给多个列键 → MAPPING_CONFLICT", () => {
    const res = resolveMapping(HEADER_A, { hours: "B" });
    expect(res.columnErrors).toContainEqual(
      expect.objectContaining({ columnKey: "hours", code: IMPORT_COLUMN_ERROR.MAPPING_CONFLICT }),
    );
  });

  it("模板 v1 表头可被识别并完整映射", async () => {
    const path = fileURLToPath(new URL("../../resources/templates/timesheet-import-v1.xlsx", import.meta.url));
    const sheets = await readXlsxFile(readFileSync(path));
    const main = sheets.find((s) => s.sheet === "工时导入");
    expect(main?.data.length).toBe(1);
    const res = resolveMapping(main?.data[0] ?? []);
    expect(res.columnErrors).toEqual([]);
    expect(Object.keys(res.mapping)).toEqual(["name", "idNo", "workDate", "hours", "rate", "remark"]);
    expect(res.mapping.rate).toEqual({ column: "E", header: "单价（元/小时）" });
  });
});
