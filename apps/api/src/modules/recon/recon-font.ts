// apps/api/src/modules/recon/recon-font.ts —— PDF 字体字符集解析与缺字兜底
// 只解析 TrueType/OpenType 的 cmap 表（format 0/4/6/12），不引入额外依赖；结果按字体路径缓存。
// 缺字（如扩展 B 区生僻字）统一替换为 "?"，避免 pdfkit 输出空白或乱码。
import { readFileSync } from "node:fs";

const codepointCache = new Map<string, ReadonlySet<number>>();

export function fontCodepoints(fontPath: string): ReadonlySet<number> {
  const hit = codepointCache.get(fontPath);
  if (hit !== undefined) return hit;
  const set = parseFontCodepoints(readFileSync(fontPath));
  codepointCache.set(fontPath, set);
  return set;
}

/** 逐码位检查：字体缺字的字符替换为 "?"；换行/回车/制表保留（由 pdfkit 处理）。 */
export function sanitizePdfText(text: string, supported: ReadonlySet<number>): string {
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0x0a || cp === 0x0d || cp === 0x09 || supported.has(cp)) out += ch;
    else out += "?";
  }
  return out;
}

function findTableOffset(buf: Buffer, tag: string): number | null {
  if (buf.length < 12) return null;
  const numTables = buf.readUInt16BE(4);
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    if (rec + 16 > buf.length) break;
    if (buf.toString("ascii", rec, rec + 4) === tag) return buf.readUInt32BE(rec + 8);
  }
  return null;
}

function parseFontCodepoints(buf: Buffer): Set<number> {
  const out = new Set<number>();
  const cmapOffset = findTableOffset(buf, "cmap");
  if (cmapOffset === null) return out;
  const numTables = buf.readUInt16BE(cmapOffset + 2);
  const seen = new Set<number>();
  for (let i = 0; i < numTables; i++) {
    const sub = cmapOffset + buf.readUInt32BE(cmapOffset + 4 + i * 8 + 4);
    if (seen.has(sub)) continue;
    seen.add(sub);
    readSubtable(buf, sub, out);
  }
  return out;
}

function readSubtable(buf: Buffer, sub: number, out: Set<number>): void {
  const format = buf.readUInt16BE(sub);
  if (format === 4) readFormat4(buf, sub, out);
  else if (format === 12) readFormat12(buf, sub, out);
  else if (format === 6) readFormat6(buf, sub, out);
  else if (format === 0) readFormat0(buf, sub, out);
}

function readFormat4(buf: Buffer, sub: number, out: Set<number>): void {
  const segCount = buf.readUInt16BE(sub + 6) / 2;
  const endBase = sub + 14;
  const startBase = endBase + segCount * 2 + 2;
  const deltaBase = startBase + segCount * 2;
  const rangeBase = deltaBase + segCount * 2;
  for (let i = 0; i < segCount; i++) {
    const end = buf.readUInt16BE(endBase + i * 2);
    const start = buf.readUInt16BE(startBase + i * 2);
    if (start > end || start === 0xffff) continue;
    const delta = buf.readInt16BE(deltaBase + i * 2);
    const rangeOffset = buf.readUInt16BE(rangeBase + i * 2);
    for (let cp = start; cp <= end; cp++) {
      const glyph = format4Glyph(buf, rangeBase + i * 2, rangeOffset, delta, cp, cp - start);
      if (glyph !== 0) out.add(cp);
    }
  }
}

function format4Glyph(
  buf: Buffer,
  rangePos: number,
  rangeOffset: number,
  delta: number,
  cp: number,
  offset: number,
): number {
  if (rangeOffset === 0) return (cp + delta) & 0xffff;
  const raw = buf.readUInt16BE(rangePos + rangeOffset + offset * 2);
  return raw === 0 ? 0 : (raw + delta) & 0xffff;
}

function readFormat12(buf: Buffer, sub: number, out: Set<number>): void {
  const groups = buf.readUInt32BE(sub + 12);
  const base = sub + 16;
  for (let i = 0; i < groups; i++) {
    const p = base + i * 12;
    const start = buf.readUInt32BE(p);
    const end = buf.readUInt32BE(p + 4);
    const startGlyph = buf.readUInt32BE(p + 8);
    for (let cp = start; cp <= end; cp++) {
      if (startGlyph + (cp - start) !== 0) out.add(cp);
    }
  }
}

function readFormat6(buf: Buffer, sub: number, out: Set<number>): void {
  const first = buf.readUInt16BE(sub + 6);
  const count = buf.readUInt16BE(sub + 8);
  for (let i = 0; i < count; i++) {
    if (buf.readUInt16BE(sub + 10 + i * 2) !== 0) out.add(first + i);
  }
}

function readFormat0(buf: Buffer, sub: number, out: Set<number>): void {
  for (let cp = 0; cp < 256; cp++) {
    if ((buf[sub + 6 + cp] ?? 0) !== 0) out.add(cp);
  }
}
