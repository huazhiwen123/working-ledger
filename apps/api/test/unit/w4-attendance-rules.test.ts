// apps/api/test/unit/w4-attendance-rules.test.ts —— W4 D9 考勤模板识别、列映射与行规则（纯函数，不碰 DB）
import { beforeAll, describe, expect, it } from "vitest";
import {
  detectMapping,
  findHeaderRow,
  resolveMapping,
} from "../../src/modules/recon/attendance/attendance-template.js";
import { evaluateAttendanceRows } from "../../src/modules/recon/attendance/attendance-rules.js";
import { SUPPLIER_ID } from "./w3-import-fixtures.js";
import { installTestEnv } from "./test-env.js";

beforeAll(installTestEnv);

const MAPPING = {
  name: { column: "A", header: "姓名" },
  idNo: { column: "B", header: "身份证号" },
  workDate: { column: "C", header: "工作日期" },
  shift: { column: "D", header: "班次" },
  hours: { column: "E", header: "工时" },
};
const CTX = { period: "2026-01", supplierId: SUPPLIER_ID };

describe("W4 考勤模板：表头扫描与别名识别", () => {
  it("说明行之后的第 3 行被识别为表头，别名（考勤日期/班制）归到考勤列", () => {
    const rows = [
      ["考勤明细表"],
      ["制表人：张三"],
      ["姓名", "考勤日期", "班制", "工时"],
      ["李四", "2026-01-05", "白班", 8],
    ];
    expect(findHeaderRow(rows)).toEqual({ rowIndex: 2, score: 4 });
    const detected = detectMapping(rows[2] ?? []);
    expect(detected.matchedCount).toBe(4);
    expect(detected.mapping).toEqual({
      name: { column: "A", header: "姓名" },
      workDate: { column: "B", header: "考勤日期" },
      shift: { column: "C", header: "班制" },
      hours: { column: "D", header: "工时" },
    });
  });

  it("无表头（命中别名 < 2）返回 null", () => {
    expect(findHeaderRow([["姓名", "备注"], ["李四", "x"]])).toBeNull();
  });
});

describe("W4 考勤模板：映射解析的缺失、冲突与覆盖", () => {
  it("缺班次列 → missingRequired 含 shift，columnErrors 报 COLUMN_MISSING", () => {
    const res = resolveMapping(["姓名", "工作日期", "工时"]);
    expect(res.missingRequired).toEqual(["shift"]);
    expect(res.columnErrors.map((e) => [e.columnKey, e.code])).toEqual([["shift", "COLUMN_MISSING"]]);
  });

  it("显式 mapping 覆盖自动识别；同列两键报 MAPPING_CONFLICT；未知键 / 越界列报 MAPPING_INVALID", () => {
    const header = ["姓名", "工作日期", "班次", "工时", "日期"];
    const ok = resolveMapping(header, { workDate: "E" });
    expect(ok.mapping.workDate).toEqual({ column: "E", header: "日期" });
    expect(ok.unmappedColumns).toEqual([{ column: "B", header: "工作日期" }]);
    expect(ok.columnErrors).toEqual([]);

    const conflict = resolveMapping(["姓名", "工作日期", "班次", "工时"], { name: "B" });
    expect(conflict.columnErrors.some((e) => e.code === "MAPPING_CONFLICT")).toBe(true);

    const bad = resolveMapping(["姓名", "工作日期", "班次", "工时"], { foo: "A", shift: "Z" });
    expect(bad.columnErrors.map((e) => [e.columnKey, e.code])).toEqual([
      ["foo", "MAPPING_INVALID"],
      ["shift", "MAPPING_INVALID"],
    ]);
  });
});

describe("W4 考勤行规则：忽略行与有效行归一化", () => {
  it("空行 / 合计行 / 单列注释各自归为 ignored；有效行给出班次与半时步长", () => {
    const rows = [
      { row: 2, cells: ["张三", "110101199001011234", "2026-01-05", "白班", 8] },
      { row: 3, cells: [] },
      { row: 4, cells: ["合计", null, null, null, 8] },
      { row: 5, cells: ["注：夜班另计"] },
    ];
    const res = evaluateAttendanceRows(rows, MAPPING, CTX);
    expect(res.outcomes.map((o) => (o.kind === "ignored" ? [o.row, o.reason] : [o.row, o.kind]))).toEqual([
      [2, "valid"],
      [3, "EMPTY_ROW"],
      [4, "TOTAL_ROW"],
      [5, "NOTE_ROW"],
    ]);
    expect([res.validRows, res.ignoredRows, res.errorRows, res.totalRows]).toEqual([1, 3, 0, 4]);
    const first = res.outcomes[0];
    if (first?.kind !== "valid") throw new Error("expected valid");
    expect(first.value).toMatchObject({
      row: 2,
      name: "张三",
      nameMasked: "张*",
      idLast4: "1234",
      workDate: "2026-01-05",
      shiftCode: "白班",
      hoursHalfStep: 16,
    });
    expect(first.value.workerKey).toMatch(/^id:[0-9a-f]+$/);
  });
});

describe("W4 考勤行规则：字段错误与重复行", () => {
  it("缺姓名 / 账期外日期 / 空班次 / 工时越界 各自定位到列与错误码", () => {
    const rows = [
      { row: 2, cells: ["", "110101199001011234", "2026-01-05", "白班", 8] },
      { row: 3, cells: ["李四", "110101199001011234", "2026-02-01", "白班", 8] },
      { row: 4, cells: ["王五", "110101199001015678", "2026-01-06", "", 8] },
      { row: 5, cells: ["赵六", "110101199001019999", "2026-01-07", "白班", 0] },
    ];
    const res = evaluateAttendanceRows(rows, MAPPING, CTX);
    expect([res.validRows, res.errorRows]).toEqual([0, 4]);
    expect(res.errors.map((e) => [e.row, e.column, e.columnKey, e.code])).toEqual([
      [2, "A", "name", "NAME_REQUIRED"],
      [3, "C", "workDate", "DATE_OUT_OF_PERIOD"],
      [4, "D", "shift", "SHIFT_REQUIRED"],
      [5, "E", "hours", "HOURS_RANGE"],
    ]);
    expect(res.errors[3]?.rawValue).toBe("0");
  });

  it("同工人同日重复 → 后者 DUPLICATE_ROW 指向首行；同日不同工人、同人不同日均通过", () => {
    const rows = [
      { row: 2, cells: ["张三", "110101199001011234", "2026-01-05", "白班", 8] },
      { row: 3, cells: ["张三", "110101199001011234", "2026-01-05", "夜班", 7.5] },
      { row: 4, cells: ["张三", "110101199001011234", "2026-01-06", "白班", 8] },
      { row: 5, cells: ["李四", "110101199001015678", "2026-01-05", "白班", 8] },
    ];
    const res = evaluateAttendanceRows(rows, MAPPING, CTX);
    expect([res.validRows, res.errorRows]).toEqual([3, 1]);
    expect(res.errors[0]).toMatchObject({ row: 3, column: "C", columnKey: "workDate", code: "DUPLICATE_ROW" });
    expect(res.errors[0]?.message).toBe("与第 2 行重复");
  });

  it("班次超 16 字符 → SHIFT_TOO_LONG", () => {
    const longShift = "班".repeat(17);
    const res = evaluateAttendanceRows(
      [{ row: 2, cells: ["张三", "110101199001011234", "2026-01-05", longShift, 8] }],
      MAPPING,
      CTX,
    );
    expect(res.errors.map((e) => [e.columnKey, e.code])).toEqual([["shift", "SHIFT_TOO_LONG"]]);
  });
});
