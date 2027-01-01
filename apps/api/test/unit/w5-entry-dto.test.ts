// apps/api/test/unit/w5-entry-dto.test.ts —— 逐日申报 DTO 契约（§5 表：422 校验口径）
import { describe, expect, it } from "vitest";
import { TimesheetEntryCreateDto } from "../../src/modules/timesheet/entry/dto/entry.dto.js";

const BASE = {
  workDate: "2026-01-05",
  worker: { name: "张三", idLast4: "1234" },
  hoursHalfStep: 16,
  rateCents: 2000,
};

describe("W5 逐日申报 DTO", () => {
  it("合法入参解析通过；idLast4 可省略", () => {
    expect(TimesheetEntryCreateDto.parse(BASE)).toMatchObject(BASE);
    expect(TimesheetEntryCreateDto.parse({ ...BASE, worker: { name: "李四" } })).toMatchObject({
      worker: { name: "李四" },
    });
  });

  it("workDate 非 YYYY-MM-DD → 拒绝", () => {
    for (const bad of ["2026-1-5", "20260105", "2026/01/05", "2026-01-05T00:00:00Z", ""]) {
      expect(() => TimesheetEntryCreateDto.parse({ ...BASE, workDate: bad })).toThrow();
    }
  });

  it("hoursHalfStep 须为 1—48 整数；rateCents 须为 0—1,000,000 整数", () => {
    for (const bad of [0, 49, 16.5, -1]) {
      expect(() => TimesheetEntryCreateDto.parse({ ...BASE, hoursHalfStep: bad })).toThrow();
    }
    for (const bad of [-1, 1_000_001, 2000.5]) {
      expect(() => TimesheetEntryCreateDto.parse({ ...BASE, rateCents: bad })).toThrow();
    }
  });

  it("worker.name 1—30 字符；idLast4 须 4 位数字；多余字段被剥离", () => {
    expect(() => TimesheetEntryCreateDto.parse({ ...BASE, worker: { name: "" } })).toThrow();
    expect(() => TimesheetEntryCreateDto.parse({ ...BASE, worker: { name: "张".repeat(31) } })).toThrow();
    expect(() => TimesheetEntryCreateDto.parse({ ...BASE, worker: { name: "张三", idLast4: "12345" } })).toThrow();
    const parsed = TimesheetEntryCreateDto.parse({ ...BASE, supplierId: "intruder", period: "2026-01" });
    expect(parsed).not.toHaveProperty("supplierId");
    expect(parsed).not.toHaveProperty("period");
  });
});
