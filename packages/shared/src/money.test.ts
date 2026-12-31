import { describe, expect, it } from "vitest";
import { Money } from "./money.js";

describe("Money（整数分唯一实现）", () => {
  it("解析带千分位与货币符号的字符串并按银行家舍入到分", () => {
    expect(Money.parse("¥1,234.5").cents).toBe(123450n);
    expect(Money.parse("0.125").cents).toBe(12n);  // 偶数不进位
    expect(Money.parse("0.135").cents).toBe(14n);  // 奇数进位
    expect(Money.parse("-12.345").cents).toBe(-1234n); // 12|34 为偶，不进位
    expect(() => Money.parse("12.3.4")).toThrow("MONEY_INVALID");
  });

  it("mulRate 用整数分计算 0.6% 通道费且不引入浮点", () => {
    expect(Money.parse("1000.00").mulRate(6n, 1000n).cents).toBe(600n);
    expect(Money.parse("1.00").mulRate(6n, 1000n).cents).toBe(1n);
  });

  it("allocate 分摊后合计严格守恒", () => {
    const parts = Money.fromCents(100n).allocate([1, 1, 1]);
    expect(parts.map((p) => p.cents)).toEqual([34n, 33n, 33n]);
    expect(parts.reduce((a, b) => a + b.cents, 0n)).toBe(100n);
    expect(Money.fromCents(-10n).allocate([1, 1]).map((p) => p.cents)).toEqual([-5n, -5n]);
    expect(() => Money.zero().allocate([0])).toThrow("MONEY_ALLOCATE_WEIGHTS_INVALID");
  });

  it("format 只在本文件完成分到展示的转换", () => {
    expect(Money.fromCents(-123456n).format(true)).toBe("-¥1,234.56");
    expect(Money.zero().format()).toBe("0.00");
  });
});
