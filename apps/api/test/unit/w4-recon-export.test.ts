// apps/api/test/unit/w4-recon-export.test.ts —— W4 导出（§8.1）：12 列定义 / 格式化 / RFC 4180 转义 / 200×12 CSV
import { describe, expect, it } from "vitest";
import {
  buildReconCsv,
  csvEscape,
  formatHoursCell,
  formatYuanFixed,
  MAX_EXPORT_ROWS,
  RECON_EXPORT_COLUMNS,
  reconRowToCells,
} from "../../src/modules/recon/recon-export.js";
import type { ReconDiffRow } from "../../src/modules/recon/dto/recon.dto.js";

const HEADERS = [
  "差异编号",
  "规则",
  "供应商",
  "账期",
  "工人",
  "证件后 4 位",
  "工作日期",
  "申报工时（小时）",
  "考勤工时（小时）",
  "申报金额（元）",
  "差异金额（元）",
  "状态",
];

function row(over: Partial<ReconDiffRow> = {}): ReconDiffRow {
  return {
    diffId: "00000000-0000-4000-8000-000000000001",
    ruleCode: "R-01",
    ruleName: "工时不一致",
    supplierName: "示例劳务有限公司",
    period: "2026-03",
    workerMasked: "张*",
    idLast4: "1234",
    workDate: "2026-03-02",
    declaredHalfSteps: 16,
    attendanceHalfSteps: 15,
    declaredAmountCents: 17600,
    amountDeltaCents: 1100,
    status: "OPEN",
    respondedAt: null,
    respondRemark: null,
    historyResponded: false,
    detail: {},
    ...over,
  };
}

/** 测试用简易 RFC 4180 行解析（支持引号字段与 "" 转义；不含换行字段）。 */
function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? "";
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

describe("W4 导出：12 列定义与上限", () => {
  it("表头 12 列与 §8.1 完全一致，顺序固定；导出上限 5,000 行", () => {
    expect(RECON_EXPORT_COLUMNS).toHaveLength(12);
    expect(RECON_EXPORT_COLUMNS.map((c) => c.header)).toEqual(HEADERS);
    expect(new Set(RECON_EXPORT_COLUMNS.map((c) => c.key)).size).toBe(12);
    expect(MAX_EXPORT_ROWS).toBe(5000);
  });
});

describe("W4 导出：金额与工时格式化", () => {
  it("工时：半时步长 → 小时（16→8、15→7.5、1→0.5、0→0）；null → 空串", () => {
    expect(formatHoursCell(16)).toBe("8");
    expect(formatHoursCell(15)).toBe("7.5");
    expect(formatHoursCell(1)).toBe("0.5");
    expect(formatHoursCell(0)).toBe("0");
    expect(formatHoursCell(null)).toBe("");
  });

  it("金额：固定 2 位小数、无千分位、负号保留；null → 空串", () => {
    expect(formatYuanFixed(17600)).toBe("176.00");
    expect(formatYuanFixed(0)).toBe("0.00");
    expect(formatYuanFixed(-1600)).toBe("-16.00");
    expect(formatYuanFixed(5)).toBe("0.05");
    expect(formatYuanFixed(987654)).toBe("9876.54");
    expect(formatYuanFixed(987654321)).toBe("9876543.21");
    expect(formatYuanFixed(null)).toBe("");
  });
});

describe("W4 导出：行映射与 RFC 4180 转义", () => {
  it("一行差异 → 12 个单元格；缺失工时/金额为空串", () => {
    expect(reconRowToCells(row())).toEqual([
      "00000000-0000-4000-8000-000000000001",
      "R-01 工时不一致",
      "示例劳务有限公司",
      "2026-03",
      "张*",
      "1234",
      "2026-03-02",
      "8",
      "7.5",
      "176.00",
      "11.00",
      "OPEN",
    ]);
    const empty = reconRowToCells(
      row({ attendanceHalfSteps: null, declaredAmountCents: null, amountDeltaCents: -1600, status: "DISPUTED" }),
    );
    expect(empty[8]).toBe("");
    expect(empty[9]).toBe("");
    expect(empty[10]).toBe("-16.00");
    expect(empty[11]).toBe("DISPUTED");
  });

  it("转义：普通字段原样；逗号/引号/换行加引号，引号翻倍", () => {
    expect(csvEscape("普通文本")).toBe("普通文本");
    expect(csvEscape("示例,劳务")).toBe('"示例,劳务"');
    expect(csvEscape('示例"劳务')).toBe('"示例""劳务"');
    expect(csvEscape("第一行\n第二行")).toBe('"第一行\n第二行"');
    expect(csvEscape("a\r\nb")).toBe('"a\r\nb"');
    expect(csvEscape('a,"b"')).toBe('"a,""b"""');
  });
});

describe("W4 导出：200 行 × 12 列 CSV", () => {
  it("BOM + 表头 1 行 + 数据 200 行；每行 12 字段；金额/工时格式与转义正确", () => {
    const rows = Array.from({ length: 200 }, (_, i) =>
      row({
        diffId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        ruleCode: i % 2 === 0 ? "R-01" : "R-03",
        ruleName: i % 2 === 0 ? "工时不一致" : "有申报无考勤",
        supplierName: i === 0 ? '示例,劳务"公司' : "示例劳务有限公司",
        declaredHalfSteps: i % 2 === 0 ? 16 : 15,
        attendanceHalfSteps: i % 2 === 0 ? 15 : null,
        declaredAmountCents: i === 1 ? 987654 : 17600,
        amountDeltaCents: i === 1 ? -1600 : 0,
        status: i % 3 === 0 ? "OPEN" : "RESOLVED",
      }),
    );
    const csv = buildReconCsv(rows);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    const lines = csv.slice(1).split("\r\n");
    expect(lines).toHaveLength(202);
    expect(lines[201]).toBe("");
    expect(parseCsvLine(lines[0] ?? "")).toEqual(HEADERS);
    const data = lines.slice(1, 201);
    expect(data).toHaveLength(200);
    for (const line of data) expect(parseCsvLine(line)).toHaveLength(12);
    const first = parseCsvLine(data[0] ?? "");
    expect(first).toEqual([
      "00000000-0000-4000-8000-000000000001",
      "R-01 工时不一致",
      '示例,劳务"公司',
      "2026-03",
      "张*",
      "1234",
      "2026-03-02",
      "8",
      "7.5",
      "176.00",
      "0.00",
      "OPEN",
    ]);
    const second = parseCsvLine(data[1] ?? "");
    expect(second[7]).toBe("7.5");
    expect(second[8]).toBe("");
    expect(second[9]).toBe("9876.54");
    expect(second[10]).toBe("-16.00");
    expect(second[11]).toBe("RESOLVED");
  });

});

describe("W4 导出：空清单", () => {
  it("仅 BOM + 表头 + CRLF", () => {
    const csv = buildReconCsv([]);
    expect(csv).toBe(`\uFEFF${HEADERS.join(",")}\r\n`);
  });
});
