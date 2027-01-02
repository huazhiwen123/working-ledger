// apps/api/src/modules/billing/billing-period.ts —— 账期解析与边界（W7 D2，纯函数，now 可注入）
// period = "YYYY-MM"（Asia/Shanghai，UTC+8 无夏令时）；仅当月或次月可建单；
// expires_at = 下一自然月 1 日 00:00 +08:00（UTC 存储）；过期不落状态，出参按 expires_at 派生 active。

export const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

const CST_OFFSET_MS = 8 * 3_600_000;

function monthIndex(year: number, month: number): number {
  return year * 12 + (month - 1);
}

function fromMonthIndex(index: number): { year: number; month: number } {
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

function pad2(n: number): string {
  return n.toString().padStart(2, "0");
}

/** 解析 "YYYY-MM"；格式非法返回 null（调用方给受控 422）。 */
export function parsePeriod(raw: string): { year: number; month: number } | null {
  if (!PERIOD_PATTERN.test(raw)) return null;
  return { year: Number(raw.slice(0, 4)), month: Number(raw.slice(5, 7)) };
}

/** 时刻对应的账期（按 +08:00 划界）：2026-12-31T16:30Z → "2027-01"。 */
export function periodOf(date: Date): string {
  const shifted = new Date(date.getTime() + CST_OFFSET_MS);
  return `${String(shifted.getUTCFullYear())}-${pad2(shifted.getUTCMonth() + 1)}`;
}

/** 当月账期。 */
export function currentPeriod(now: Date): string {
  return periodOf(now);
}

/** 次月账期（跨年安全）。 */
export function nextPeriod(now: Date): string {
  const { year, month } = fromMonthIndex(monthIndexOf(now) + 1);
  return `${String(year)}-${pad2(month)}`;
}

function monthIndexOf(date: Date): number {
  const shifted = new Date(date.getTime() + CST_OFFSET_MS);
  return monthIndex(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1);
}

/** 账期结束边界（不含）：下一自然月 1 日 00:00 +08:00 对应的 UTC 时刻。
 *  "2027-01" → 2027-01-31T16:00:00.000Z；"2027-12" → 2027-12-31T16:00:00.000Z（跨年）。 */
export function periodEndExclusive(period: string): Date | null {
  const parsed = parsePeriod(period);
  if (parsed === null) return null;
  const { year, month } = fromMonthIndex(monthIndex(parsed.year, parsed.month) + 1);
  return new Date(Date.UTC(year, month - 1, 1, 0, 0, 0) - CST_OFFSET_MS);
}

/** 建单窗口：period 必须是 now（+08:00）的当月或次月。 */
export function isPeriodAllowed(period: string, now: Date): boolean {
  const parsed = parsePeriod(period);
  if (parsed === null) return false;
  const idx = monthIndex(parsed.year, parsed.month);
  return idx === monthIndexOf(now) || idx === monthIndexOf(now) + 1;
}
