// packages/shared/src/money.ts —— 代码 5-2（人工逐行复核 #1）
/** 金额以「分」为单位的整数。禁止在本文件之外对金额做四则运算。 */

export class Money {
  private constructor(readonly cents: bigint) {
    if (typeof cents !== "bigint") throw new TypeError("Money 只接受 bigint");
  }

  static zero(): Money {
    return new Money(0n);
  }

  static fromCents(c: bigint): Money {
    return new Money(c);
  }

  /** 字符串优先，浮点仅作兼容入口；第 3 位小数起按银行家舍入到分。 */
  static parse(input: string | number): Money {
    const s = String(input).replace(/[,\s¥￥]/g, "");
    const label = String(input);
    if (!/^-?\d+(\.\d{1,6})?$/.test(s)) throw new Error(`MONEY_INVALID: ${label}`);
    const neg = s.startsWith("-");
    const [i, f = ""] = s.replace("-", "").split(".");
    if (i === undefined) throw new Error(`MONEY_INVALID: ${label}`);
    const frac = (f + "000000").slice(0, 6);
    let cents = BigInt(i) * 100n + BigInt(frac.slice(0, 2));
    const rest = BigInt(frac.slice(2));
    if (rest > 5000n || (rest === 5000n && (cents & 1n) === 1n)) cents += 1n;
    return new Money(neg ? -cents : cents);
  }

  add(o: Money): Money {
    return new Money(this.cents + o.cents);
  }

  sub(o: Money): Money {
    return new Money(this.cents - o.cents);
  }

  isNegative(): boolean {
    return this.cents < 0n;
  }

  equals(o: Money): boolean {
    return this.cents === o.cents;
  }

  /** 按比率计算：费率 0.6% → mulRate(6n, 1000n)。整数运算，银行家舍入。 */
  mulRate(num: bigint, den: bigint): Money {
    if (den === 0n) throw new Error("MONEY_DIV_ZERO");
    const prod = this.cents * num;
    let q = prod / den;
    const r = prod % den;
    const twice = (r < 0n ? -r : r) * 2n;
    if (twice > den || (twice === den && (q & 1n) === 1n)) q += prod < 0n ? -1n : 1n;
    return new Money(q);
  }

  /** 按比率向上取整（「不低于」语义）：预收 50% → mulRateCeil(5000n, 10000n)，W7 D4。
   *  纯 BigInt：(cents*num + den - 1n) / den；奇数分向上取整，保证预收额 ≥ 名义比例。
   *  负值明确拒绝（预收/费率口径不适用负数）：金额为负、num 为负、den ≤ 0 均抛 MONEY_MUL_RATE_CEIL_INVALID。 */
  mulRateCeil(num: bigint, den: bigint): Money {
    if (this.cents < 0n || num < 0n || den <= 0n) {
      throw new Error("MONEY_MUL_RATE_CEIL_INVALID");
    }
    return new Money((this.cents * num + den - 1n) / den);
  }

  /** 分摊到 n 份且合计不变（余数按顺序补给前几份）。weights 须为非负整数。 */
  allocate(weights: number[]): Money[] {
    const total = weights.reduce((a, b) => a + b, 0);
    if (total <= 0 || !weights.every((w) => Number.isInteger(w) && w >= 0)) {
      throw new Error("MONEY_ALLOCATE_WEIGHTS_INVALID");
    }
    const raw = weights.map((w) => (this.cents * BigInt(w)) / BigInt(total));
    const out = [...raw];
    let rest = this.cents - raw.reduce((a, b) => a + b, 0n);
    for (let i = 0; rest !== 0n; i = (i + 1) % out.length) {
      const step = rest > 0n ? 1n : -1n;
      const current = out[i];
      if (current === undefined) break;
      out[i] = current + step;
      rest -= step;
    }
    return out.map((c) => new Money(c));
  }

  format(withSymbol = false): string {
    const neg = this.cents < 0n;
    const abs = neg ? -this.cents : this.cents;
    const yuan = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const cent = (abs % 100n).toString().padStart(2, "0");
    return `${neg ? "-" : ""}${withSymbol ? "¥" : ""}${yuan}.${cent}`;
  }
}
