// apps/api/test/unit/w3-import-rules.test.ts —— W3 归一化与行规则纯函数（P9）
import { describe, expect, it } from "vitest";
import {
  calcAmountCents,
  normalizeAttendance,
  normalizeDate,
  normalizeHours,
  normalizeIdNo,
  normalizeName,
  normalizeRate,
  rawValueForError,
} from "../../src/modules/timesheet/import/normalize.js";
import {
  classifyIgnoredRow,
  evaluateRows,
  periodYear,
  type ImportContext,
  type RowOutcome,
} from "../../src/modules/timesheet/import/row-rules.js";
import type { ColumnMapping, RawCell } from "../../src/modules/timesheet/import/template.js";
import { installTestEnv } from "./test-env.js";

const MAPPING: ColumnMapping = {
  name: { column: "A", header: "姓名" },
  idNo: { column: "B", header: "身份证号" },
  workDate: { column: "C", header: "工作日期" },
  hours: { column: "D", header: "工时" },
  rate: { column: "E", header: "单价" },
  remark: { column: "F", header: "备注" },
};
const CTX: ImportContext = { period: "2026-01", supplierId: "sup-1", defaultRateCents: 2200 };
const ID = "110101199001011234";

function evalRows(rows: RawCell[][], mapping: ColumnMapping = MAPPING, startRow = 2): RowOutcome[] {
  installTestEnv();
  const input = rows.map((cells, i) => ({ row: startRow + i, cells }));
  return evaluateRows(input, mapping, CTX).outcomes;
}

describe("W3 日期归一化", () => {
  it("接受 Date / 连字符 / 斜杠 / 点 / 紧凑 / 中文月日（补账期年）", () => {
    expect(normalizeDate("2026-01-05", 2026)).toEqual({ ok: true, date: "2026-01-05" });
    expect(normalizeDate("2026/1/5", 2026)).toEqual({ ok: true, date: "2026-01-05" });
    expect(normalizeDate("2026.1.5", 2026)).toEqual({ ok: true, date: "2026-01-05" });
    expect(normalizeDate("20260105", 2026)).toEqual({ ok: true, date: "2026-01-05" });
    expect(normalizeDate("1月7日", 2026)).toEqual({ ok: true, date: "2026-01-07" });
    expect(normalizeDate("2026年1月7日", 2026)).toEqual({ ok: true, date: "2026-01-07" });
    expect(normalizeDate(new Date(Date.UTC(2026, 0, 5)), 2026)).toEqual({ ok: true, date: "2026-01-05" });
  });

  it("非法日期 / 越界 / 空值 → DATE_INVALID", () => {
    for (const value of ["2026-02-30", "2026-13-01", "abc", "", null, 45678, "1999-12-31"]) {
      expect(normalizeDate(value, 2026)).toEqual({ ok: false, code: "DATE_INVALID" });
    }
  });
});

describe("W3 工时与单价归一化", () => {
  it("工时：数值 / 文本 / 后缀 → 半时步长", () => {
    expect(normalizeHours(8)).toEqual({ ok: true, hoursHalfStep: 16 });
    expect(normalizeHours("8.5")).toEqual({ ok: true, hoursHalfStep: 17 });
    expect(normalizeHours("8小时")).toEqual({ ok: true, hoursHalfStep: 16 });
    expect(normalizeHours("7.5")).toEqual({ ok: true, hoursHalfStep: 15 });
    expect(normalizeHours("8.0")).toEqual({ ok: true, hoursHalfStep: 16 });
    expect(normalizeHours(" 8 h ")).toEqual({ ok: true, hoursHalfStep: 16 });
    expect(normalizeHours(24)).toEqual({ ok: true, hoursHalfStep: 48 });
  });

  it("工时：空 / 非数字 / 非 0.5 步长 / 越界分别报错", () => {
    expect(normalizeHours(null)).toEqual({ ok: false, code: "HOURS_REQUIRED" });
    expect(normalizeHours("  ")).toEqual({ ok: false, code: "HOURS_REQUIRED" });
    expect(normalizeHours("abc")).toEqual({ ok: false, code: "HOURS_INVALID" });
    expect(normalizeHours(true)).toEqual({ ok: false, code: "HOURS_INVALID" });
    expect(normalizeHours(0.3)).toEqual({ ok: false, code: "HOURS_STEP" });
    expect(normalizeHours(-2)).toEqual({ ok: false, code: "HOURS_RANGE" });
    expect(normalizeHours(0)).toEqual({ ok: false, code: "HOURS_RANGE" });
    expect(normalizeHours(24.5)).toEqual({ ok: false, code: "HOURS_RANGE" });
  });

  it("单价：数值 / 文本（元、¥、千分位）→ 整数分；空 → null", () => {
    expect(normalizeRate(22)).toEqual({ ok: true, rateCents: 2200 });
    expect(normalizeRate("22元")).toEqual({ ok: true, rateCents: 2200 });
    expect(normalizeRate("¥22.5")).toEqual({ ok: true, rateCents: 2250 });
    expect(normalizeRate("1,234.5")).toEqual({ ok: true, rateCents: 123450 });
    expect(normalizeRate(null)).toEqual({ ok: true, rateCents: null });
    expect(normalizeRate("  ")).toEqual({ ok: true, rateCents: null });
    expect(normalizeRate(10000)).toEqual({ ok: true, rateCents: 1000000 });
  });

  it("单价：负数 / 非数字 / 超上限 → RATE_INVALID", () => {
    for (const value of [-1, "-5", "abc", 10000.01, "10000.01"]) {
      expect(normalizeRate(value)).toEqual({ ok: false, code: "RATE_INVALID" });
    }
  });

  it("金额：单价 × 半时步长 / 2，Money 银行家舍入", () => {
    expect(calcAmountCents(2200, 16)).toBe(17600);
    expect(calcAmountCents(2200, 17)).toBe(18700);
    expect(calcAmountCents(2200, 3)).toBe(3300);
    expect(calcAmountCents(3, 1)).toBe(2);
    expect(() => calcAmountCents(-1, 2)).toThrow(RangeError);
    expect(() => calcAmountCents(2200, 49)).toThrow(RangeError);
  });
});

describe("W3 出勤 / 姓名 / 身份证 / 错误原值", () => {
  it("出勤符号：正常 / 缺勤 / 其他 / 空", () => {
    for (const value of ["√", "✓", "是", "出勤", "正常", "Y", "y", 1, "1"]) {
      expect(normalizeAttendance(value)).toBe("present");
    }
    for (const value of ["×", "✗", "X", "否", "休", "请假", "缺勤", 0, "0"]) {
      expect(normalizeAttendance(value)).toBe("absent");
    }
    expect(normalizeAttendance("?")).toBe("invalid");
    expect(normalizeAttendance(null)).toBe("empty");
    expect(normalizeAttendance("  ")).toBe("empty");
  });

  it("姓名与身份证：trim、末 4 位、掩码；不校验校验位", () => {
    expect(normalizeName(" 张三 ")).toBe("张三");
    expect(normalizeName("\u3000李四\u3000")).toBe("李四");
    expect(normalizeName("  ")).toBeNull();
    expect(normalizeIdNo(ID)).toEqual({ ok: true, idLast4: "1234", masked: "********1234" });
    expect(normalizeIdNo("11010119910202234X")).toEqual({ ok: true, idLast4: "234X", masked: "********234X" });
    expect(normalizeIdNo(null)).toEqual({ ok: true, idLast4: null, masked: null });
    expect(normalizeIdNo("123")).toEqual({ ok: false, code: "ID_NO_INVALID" });
    expect(normalizeIdNo("1.10101E+17")).toEqual({ ok: false, code: "ID_NO_INVALID" });
  });

  it("错误 rawValue：身份证只给掩码，文本截断 64 字符，空值不写", () => {
    expect(rawValueForError("idNo", ID)).toBe("********1234");
    expect(rawValueForError("hours", -2)).toBe("-2");
    expect(rawValueForError("name", "  张三  ")).toBe("张三");
    expect(rawValueForError("name", "x".repeat(100))).toHaveLength(64);
    expect(rawValueForError("hours", null)).toBeUndefined();
    expect(rawValueForError("hours", "  ")).toBeUndefined();
  });
});

describe("W3 忽略行识别", () => {
  it("全空 / 合计 / 单列注释 / 出勤 × → 忽略；正常行不忽略", () => {
    const withAttendance: ColumnMapping = { ...MAPPING, attendance: { column: "G", header: "出勤" } };
    expect(classifyIgnoredRow([null, null, null], MAPPING)).toBe("EMPTY_ROW");
    expect(classifyIgnoredRow(["合计", null, null, 41], MAPPING)).toBe("TOTAL_ROW");
    expect(classifyIgnoredRow(["注：王五 1月7日 实际出勤 8 小时"], MAPPING)).toBe("NOTE_ROW");
    expect(classifyIgnoredRow(["林二", ID, "2026-01-06", null, 0, "请假", "×"], withAttendance)).toBe("ATTENDANCE_ABSENT");
    expect(classifyIgnoredRow(["张三", ID, "2026-01-05", 8, 22, null], MAPPING)).toBeNull();
  });
});

describe("W3 行字段校验与错误定位", () => {
  it("有效行：归一结果、金额、掩码与工人键", () => {
    const outcome = evalRows([[" 张三 ", ID, "2026/1/5", "8小时", "22元", null]])[0];
    expect(outcome?.kind).toBe("valid");
    if (outcome?.kind !== "valid") throw new Error("expected valid");
    expect(outcome.value).toMatchObject({
      row: 2, name: "张三", nameMasked: "张*", idLast4: "1234",
      workDate: "2026-01-05", hoursHalfStep: 16, rateCents: 2200, amountCents: 17600,
    });
    expect(outcome.value.workerKey.startsWith("id:")).toBe(true);
  });

  it("缺省单价用请求默认值；无身份证走姓名键", () => {
    const mapping: ColumnMapping = {
      name: { column: "A", header: "姓名" },
      workDate: { column: "B", header: "日期" },
      hours: { column: "C", header: "工时" },
    };
    const outcome = evalRows([["吴五", "20260111", 8]], mapping)[0];
    if (outcome?.kind !== "valid") throw new Error("expected valid");
    expect(outcome.value).toMatchObject({ rateCents: 2200, amountCents: 17600 });
    expect(outcome.value.workerKey).toBe("name:吴*");
  });

  it("字段错误定位到列字母 + 列键 + 中文提示，身份证原文不出现", () => {
    const outcome = evalRows([["赵六", "123", "2026-01-08", null, 22, null]])[0];
    if (outcome?.kind !== "error") throw new Error("expected error");
    expect(outcome.errors.map((e) => [e.row, e.column, e.columnKey, e.code])).toEqual([
      [2, "B", "idNo", "ID_NO_INVALID"],
      [2, "D", "hours", "HOURS_REQUIRED"],
    ]);
    expect(outcome.errors[0]?.rawValue).toBe("****");
    expect(outcome.errors[1]?.rawValue).toBeUndefined();
  });

  it("日期不在账期 → DATE_OUT_OF_PERIOD；名称超长 → NAME_TOO_LONG", () => {
    const outcomes = evalRows([
      ["张三", ID, "2026-02-01", 8, 22, null],
      ["名".repeat(31), ID, "2026-01-05", 8, 22, null],
    ]);
    const first = outcomes[0];
    if (first?.kind !== "error") throw new Error("expected error");
    expect(first.errors[0]).toMatchObject({ column: "C", columnKey: "workDate", code: "DATE_OUT_OF_PERIOD" });
    const second = outcomes[1];
    if (second?.kind !== "error") throw new Error("expected error");
    expect(second.errors[0]).toMatchObject({ column: "A", columnKey: "name", code: "NAME_TOO_LONG" });
  });
});

describe("W3 重复行判定", () => {
  it("同工人同日期：首个保留，后续报错指向首行", () => {
    const outcomes = evalRows([
      ["张三", ID, "2026/1/5", 8, 22, null],
      ["张三", ID, "2026-01-05", 8, 22, "重复行"],
    ]);
    expect(outcomes[0]?.kind).toBe("valid");
    const second = outcomes[1];
    if (second?.kind !== "error") throw new Error("expected error");
    expect(second.errors).toEqual([
      { row: 3, column: "C", columnKey: "workDate", code: "DUPLICATE_ROW", message: "与第 2 行重复", rawValue: "2026-01-05" },
    ]);
  });

  it("首行有错仍作为重复基准：缺工时行后的同日行报重复", () => {
    const outcomes = evalRows([
      ["刘四", ID, "2026-01-09", null, 22, null],
      ["刘四", ID, "2026-01-09", 8, 22, null],
    ]);
    const first = outcomes[0];
    if (first?.kind !== "error") throw new Error("expected error");
    expect(first.errors.map((e) => e.code)).toEqual(["HOURS_REQUIRED"]);
    const second = outcomes[1];
    if (second?.kind !== "error") throw new Error("expected error");
    expect(second.errors.map((e) => [e.code, e.message])).toEqual([["DUPLICATE_ROW", "与第 2 行重复"]]);
  });

  it("忽略行不参与重复判定；账期非法抛 RangeError", () => {
    const withAttendance: ColumnMapping = { ...MAPPING, attendance: { column: "G", header: "出勤" } };
    const outcomes = evalRows(
      [
        ["林二", ID, "2026-01-06", 8, 22, null, "×"],
        ["林二", ID, "2026-01-06", 8, 22, null, "√"],
      ],
      withAttendance,
    );
    expect(outcomes.map((o) => o.kind)).toEqual(["ignored", "valid"]);
    expect(() => periodYear("2026-13")).toThrow(RangeError);
  });
});
