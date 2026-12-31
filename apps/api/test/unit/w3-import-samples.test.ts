// apps/api/test/unit/w3-import-samples.test.ts —— W3 三份合成样本逐行回归（纯函数层，不碰 DB；P9）
// 口径见 docs/W3工时导入设计方案.md §8；真实样本到位后按 §10 另补用例，不得以合成样本冒充验收。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import readXlsxFile from "read-excel-file/node";
import { beforeAll, describe, expect, it } from "vitest";
import {
  evaluateRows,
  type ImportContext,
  type NormalizedImportRow,
  type RowOutcome,
} from "../../src/modules/timesheet/import/row-rules.js";
import {
  findHeaderRow,
  resolveMapping,
  type ColumnMapping,
  type MappingResolution,
  type RawCell,
} from "../../src/modules/timesheet/import/template.js";
import { installTestEnv } from "./test-env.js";

const CTX: ImportContext = {
  period: "2026-01",
  supplierId: "33333333-3333-4333-8333-333333333333",
  defaultRateCents: 2200,
};

interface LoadedSheet {
  name: string;
  rows: RawCell[][];
}

interface SampleContext {
  headerRowIndex: number;
  mapping: ColumnMapping;
  resolution: MappingResolution;
  result: ReturnType<typeof evaluateRows>;
}

async function loadSheets(file: string): Promise<LoadedSheet[]> {
  const path = fileURLToPath(new URL(`../fixtures/${file}`, import.meta.url));
  const sheets = await readXlsxFile(readFileSync(path));
  return sheets.map((s) => ({ name: s.sheet, rows: s.data }));
}

function runSample(sheets: LoadedSheet[], sheetName: string): SampleContext {
  const selected = sheets.find((s) => s.name === sheetName);
  if (selected === undefined) throw new Error(`sheet not found: ${sheetName}`);
  const header = findHeaderRow(selected.rows);
  if (header === null) throw new Error("header not found");
  const resolution = resolveMapping(selected.rows[header.rowIndex] ?? []);
  const input = selected.rows
    .slice(header.rowIndex + 1)
    .map((cells, i) => ({ row: header.rowIndex + 2 + i, cells }));
  return {
    headerRowIndex: header.rowIndex,
    mapping: resolution.mapping,
    resolution,
    result: evaluateRows(input, resolution.mapping, CTX),
  };
}

function outcomeOf(ctx: SampleContext, row: number): RowOutcome {
  const found = ctx.result.outcomes.find((o) => o.row === row);
  if (found === undefined) throw new Error(`row not found: ${String(row)}`);
  return found;
}

function validValue(ctx: SampleContext, row: number): NormalizedImportRow {
  const outcome = outcomeOf(ctx, row);
  if (outcome.kind !== "valid") throw new Error(`row ${String(row)} expected valid, got ${outcome.kind}`);
  return outcome.value;
}

function errorOf(ctx: SampleContext, row: number): { code: string; column: string | null; columnKey: string | null; message: string; rawValue?: string }[] {
  const outcome = outcomeOf(ctx, row);
  if (outcome.kind !== "error") throw new Error(`row ${String(row)} expected error, got ${outcome.kind}`);
  return outcome.errors;
}

describe("W3 合成样本 A（synthetic-factory-a.xlsx / sheet 1月工时）", () => {
  let sheets: LoadedSheet[] = [];
  let ctx: SampleContext;

  beforeAll(async () => {
    installTestEnv();
    sheets = await loadSheets("synthetic-factory-a.xlsx");
    ctx = runSample(sheets, "1月工时");
  });

  it("2 个 sheet；表头在第 3 行，6 列自动映射", () => {
    expect(sheets.map((s) => s.name)).toEqual(["1月工时", "说明"]);
    expect(ctx.headerRowIndex).toBe(2);
    expect(ctx.mapping.name?.column).toBe("A");
    expect(ctx.mapping.idNo?.column).toBe("B");
    expect(ctx.mapping.workDate?.column).toBe("C");
    expect(ctx.mapping.hours?.column).toBe("D");
    expect(ctx.mapping.rate?.column).toBe("E");
    expect(ctx.mapping.remark?.column).toBe("F");
    expect(ctx.resolution.columnErrors).toEqual([]);
  });

  it("汇总：数据行 11 = 有效 5 + 错误 3 + 忽略 3", () => {
    expect(ctx.result).toMatchObject({ totalRows: 11, validRows: 5, errorRows: 3, ignoredRows: 3 });
  });

  it("r4 / r5 / r6 / r10 / r11 有效，金额按 D10", () => {
    expect(validValue(ctx, 4)).toMatchObject({
      name: "张三", nameMasked: "张*", idLast4: "1234",
      workDate: "2026-01-05", hoursHalfStep: 16, rateCents: 2200, amountCents: 17600,
    });
    expect(validValue(ctx, 5)).toMatchObject({ workDate: "2026-01-06", hoursHalfStep: 17, rateCents: 2200, amountCents: 18700 });
    expect(validValue(ctx, 6)).toMatchObject({ name: "王五", workDate: "2026-01-07", hoursHalfStep: 16 });
    expect(validValue(ctx, 10)).toMatchObject({ name: "孙八", rateCents: 2200, amountCents: 17600 });
    expect(validValue(ctx, 11)).toMatchObject({ name: "周九", hoursHalfStep: 21, amountCents: 23100 });
  });

  it("r7 重复 / r8 缺工时 / r9 负数 → 定位到列", () => {
    expect(errorOf(ctx, 7)).toEqual([
      { row: 7, column: "C", columnKey: "workDate", code: "DUPLICATE_ROW", message: "与第 4 行重复", rawValue: "2026/1/5" },
    ]);
    expect(errorOf(ctx, 8)).toEqual([
      { row: 8, column: "D", columnKey: "hours", code: "HOURS_REQUIRED", message: "工时不能为空" },
    ]);
    expect(errorOf(ctx, 9)).toEqual([
      { row: 9, column: "D", columnKey: "hours", code: "HOURS_RANGE", message: "工时须大于 0 且不超过 24 小时", rawValue: "-2" },
    ]);
  });

  it("r12 空行 / r13 合计 / r14 注释 → 忽略", () => {
    expect(outcomeOf(ctx, 12)).toMatchObject({ kind: "ignored", reason: "EMPTY_ROW" });
    expect(outcomeOf(ctx, 13)).toMatchObject({ kind: "ignored", reason: "TOTAL_ROW" });
    expect(outcomeOf(ctx, 14)).toMatchObject({ kind: "ignored", reason: "NOTE_ROW" });
  });
});

describe("W3 合成样本 B（synthetic-factory-b.xlsx / sheet Sheet1）", () => {
  let ctx: SampleContext;

  beforeAll(async () => {
    installTestEnv();
    ctx = runSample(await loadSheets("synthetic-factory-b.xlsx"), "Sheet1");
  });

  it("表头 r1 共 8 列；序号 / 班组未映射", () => {
    expect(ctx.headerRowIndex).toBe(0);
    expect(ctx.mapping.name?.column).toBe("B");
    expect(ctx.mapping.idNo?.column).toBe("C");
    expect(ctx.mapping.workDate?.column).toBe("E");
    expect(ctx.mapping.attendance?.column).toBe("F");
    expect(ctx.mapping.hours?.column).toBe("G");
    expect(ctx.mapping.remark?.column).toBe("H");
    expect(ctx.resolution.unmappedColumns.map((c) => c.header)).toEqual(["序号", "班组"]);
    expect(ctx.resolution.columnErrors).toEqual([]);
  });

  it("汇总：数据行 9 = 有效 5 + 错误 3 + 忽略 1", () => {
    expect(ctx.result).toMatchObject({ totalRows: 9, validRows: 5, errorRows: 3, ignoredRows: 1 });
  });

  it("r2 / r3 / r4 / r6 / r7 有效（含 12 小时跨夜班）", () => {
    expect(validValue(ctx, 2)).toMatchObject({ name: "陈一", workDate: "2026-01-05", hoursHalfStep: 16, amountCents: 17600 });
    expect(validValue(ctx, 3)).toMatchObject({ name: "陈一", workDate: "2026-01-06", hoursHalfStep: 16 });
    expect(validValue(ctx, 4)).toMatchObject({ name: "林二", workDate: "2026-01-05", hoursHalfStep: 16 });
    expect(validValue(ctx, 6)).toMatchObject({ name: "黄三", workDate: "2026-01-07", hoursHalfStep: 24, amountCents: 26400 });
    expect(validValue(ctx, 7)).toMatchObject({ name: "黄三", workDate: "2026-01-08", hoursHalfStep: 24 });
  });

  it("r5 出勤 × → 忽略 ATTENDANCE_ABSENT", () => {
    expect(outcomeOf(ctx, 5)).toMatchObject({ kind: "ignored", reason: "ATTENDANCE_ABSENT" });
  });

  it("r8 空工时 / r9 同日重复 / r10 姓名缺失 → 定位到列", () => {
    expect(errorOf(ctx, 8)).toEqual([
      { row: 8, column: "G", columnKey: "hours", code: "HOURS_REQUIRED", message: "工时不能为空" },
    ]);
    expect(errorOf(ctx, 9)).toEqual([
      { row: 9, column: "E", columnKey: "workDate", code: "DUPLICATE_ROW", message: "与第 8 行重复", rawValue: "2026-01-09" },
    ]);
    expect(errorOf(ctx, 10)).toEqual([
      { row: 10, column: "B", columnKey: "name", code: "NAME_REQUIRED", message: "姓名不能为空" },
    ]);
  });
});

describe("W3 合成样本 C（synthetic-factory-c.xlsx / sheet 工时明细）", () => {
  let ctx: SampleContext;

  beforeAll(async () => {
    installTestEnv();
    ctx = runSample(await loadSheets("synthetic-factory-c.xlsx"), "工时明细");
  });

  it("表头 r1 共 5 列，无身份证列不报列级错误；项目未映射", () => {
    expect(ctx.headerRowIndex).toBe(0);
    expect(ctx.mapping.name?.column).toBe("A");
    expect(ctx.mapping.workDate?.column).toBe("B");
    expect(ctx.mapping.hours?.column).toBe("C");
    expect(ctx.mapping.remark?.column).toBe("E");
    expect(ctx.mapping.idNo).toBeUndefined();
    expect(ctx.resolution.unmappedColumns.map((c) => c.header)).toEqual(["项目"]);
    expect(ctx.resolution.columnErrors).toEqual([]);
  });

  it("汇总：数据行 9 = 有效 7 + 错误 1 + 忽略 1", () => {
    expect(ctx.result).toMatchObject({ totalRows: 9, validRows: 7, errorRows: 1, ignoredRows: 1 });
  });

  it("r2—r7 / r9 有效：紧凑日期、7.5、文本 8.0、姓名掩码键、缺省单价", () => {
    expect(validValue(ctx, 2)).toMatchObject({ name: "吴五", workDate: "2026-01-11", hoursHalfStep: 16, rateCents: 2200, amountCents: 17600 });
    expect(validValue(ctx, 2).workerKey).toBe("name:吴*");
    expect(validValue(ctx, 3)).toMatchObject({ name: "吴五", workDate: "2026-01-12", hoursHalfStep: 16 });
    expect(validValue(ctx, 4)).toMatchObject({ name: "郑六", workDate: "2026-01-11", hoursHalfStep: 15, amountCents: 16500 });
    expect(validValue(ctx, 5)).toMatchObject({ name: "郑六", workDate: "2026-01-12", hoursHalfStep: 16 });
    expect(validValue(ctx, 6)).toMatchObject({ name: "冯七", workDate: "2026-01-11", hoursHalfStep: 16 });
    expect(validValue(ctx, 7)).toMatchObject({ name: "冯七", workDate: "2026-01-12", hoursHalfStep: 16 });
    expect(validValue(ctx, 9)).toMatchObject({ name: "褚八", workDate: "2026-01-13", hoursHalfStep: 16 });
  });

  it("r8 重复 → 指向第 7 行；r10 合计 → 忽略", () => {
    expect(errorOf(ctx, 8)).toEqual([
      { row: 8, column: "B", columnKey: "workDate", code: "DUPLICATE_ROW", message: "与第 7 行重复", rawValue: "2026-01-12" },
    ]);
    expect(outcomeOf(ctx, 10)).toMatchObject({ kind: "ignored", reason: "TOTAL_ROW" });
  });
});
