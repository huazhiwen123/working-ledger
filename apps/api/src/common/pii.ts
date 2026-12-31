// apps/api/src/common/pii.ts —— 代码 5-8（人工逐行复核 #12）
import { createHmac, timingSafeEqual } from "node:crypto";
import { loadConfig } from "./config.js";

const key = (): string => loadConfig(process.env).PII_HMAC_KEY;

export interface PiiParts {
  idLast4: string;
  nameFirstChar: string;
  supplierId: string;
}

/** 盲索引：同一人 + 同一供应商 → 同一索引；不同供应商 → 不同索引（避免跨供应商画像）。 */
export function blindIndex(p: PiiParts): string {
  const normalized = [
    p.supplierId.trim().toLowerCase(),
    p.idLast4.trim(),
    p.nameFirstChar.trim(),
  ].join("|");
  return createHmac("sha256", key()).update(normalized).digest("hex");
}

/** 用于“同一人重复申报”检测：按 (supplier, index) 分组计数，不还原任何原文。 */
export function samePerson(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** 展示用掩码：姓名首字 + *，证件后四位。掩码本身按需计算，不落原文。 */
export const maskName = (n: string): string =>
  n ? n.slice(0, 1) + "*".repeat(Math.max(1, n.length - 1)) : "";

export const maskId = (id: string): string =>
  id.length >= 4 ? "********" + id.slice(-4) : "****";
