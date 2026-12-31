#!/usr/bin/env node
// W0 复验自动核对（只读）：按 docs/W0留证与验收.md 第四节「复验条件」逐项检查留证。
// 用法：npm run w0:check   全部通过 exit 0，否则 exit 1。
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

const ROOT = process.cwd();
const ATT = "docs/w0-evidence/attachments";
const EXTS = [".pdf", ".png", ".jpg", ".jpeg", ".docx", ".md"];
const ID_RE = /(?<!\d)\d{17}[\dXx](?!\d)/g;
const PHONE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;

function filesWithPrefix(prefix) {
  const dir = join(ROOT, ATT);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => {
      if (!n.startsWith(prefix)) return false;
      const ext = n.slice(n.lastIndexOf(".")).toLowerCase();
      if (!EXTS.includes(ext)) return false;
      const st = statSync(join(dir, n));
      return st.isFile() && st.size > 0;
    })
    .sort();
}

function readText(rel) {
  const p = join(ROOT, rel);
  return existsSync(p) ? readFileSync(p, "utf8") : "";
}

// ---------- xlsx 纯文本抽取（不引第三方依赖：读 zip 中央目录 + inflateRaw） ----------
function readZipEntries(buf) {
  let eocd = -1;
  const min = Math.max(0, buf.length - 22 - 65535);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    entries.push({
      name: buf.subarray(p + 46, p + 46 + nameLen).toString("utf8"),
      method: buf.readUInt16LE(p + 10),
      compSize: buf.readUInt32LE(p + 20),
      localOffset: buf.readUInt32LE(p + 42),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZipEntry(buf, e) {
  const p = e.localOffset;
  if (buf.readUInt32LE(p) !== 0x04034b50) return "";
  const start = p + 30 + buf.readUInt16LE(p + 26) + buf.readUInt16LE(p + 28);
  const data = buf.subarray(start, start + e.compSize);
  if (e.method === 0) return data.toString("utf8");
  if (e.method === 8) return inflateRawSync(data).toString("utf8");
  return "";
}

function xlsxText(file) {
  const buf = readFileSync(file);
  const entries = readZipEntries(buf);
  if (!entries) return "";
  const parts = [];
  for (const e of entries) {
    if (!/^xl\/(sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(e.name)) continue;
    parts.push(readZipEntry(buf, e).replace(/<[^>]+>/g, " "));
  }
  return parts.join("\n");
}

// ---------- 逐项核对 ----------
function item1() {
  const hr = filesWithPrefix("01-labor-bureau-");
  const lawyer = filesWithPrefix("01-lawyer-opinion-");
  const missing = [];
  if (!hr.length) missing.push(`缺 ${ATT}/01-labor-bureau-*（人社局咨询记录：日期/受理单位/答复要点）`);
  if (!lawyer.length) missing.push(`缺 ${ATT}/01-lawyer-opinion-*（律师书面意见：签字/盖章）`);
  return { pass: missing.length === 0, missing, found: [...hr, ...lawyer] };
}

function item2() {
  const cert = filesWithPrefix("02-wechat-cert-");
  const fee = filesWithPrefix("02-wxpay-fee-");
  const missing = [];
  if (!cert.length) missing.push(`缺 ${ATT}/02-wechat-cert-*（小程序认证主体/有效期/核准类目截图）`);
  if (!fee.length) missing.push(`缺 ${ATT}/02-wxpay-fee-*（商户号状态 + 费率截图：0.6%/1%、不开委托代扣）`);
  return { pass: missing.length === 0, missing, found: [...cert, ...fee] };
}

function pluginRowsFilled() {
  const md = readText("docs/w0-evidence/03-uni-app许可与插件核查.md");
  const idx = md.indexOf("## 插件清单");
  if (idx < 0) return 0;
  const section = md.slice(idx).split("\n").slice(1);
  let rows = 0;
  for (const line of section) {
    if (line.startsWith("## ")) break;
    const t = line.trim();
    if (!t.startsWith("|")) continue;
    if (t.includes("---") || t.includes("插件/组件")) continue;
    if (t.includes("待填")) continue;
    rows++;
  }
  return rows;
}

function item3() {
  const missing = [];
  let miniPkg = {};
  try {
    miniPkg = JSON.parse(readText("apps/mini/package.json") || "{}");
  } catch {
    miniPkg = {};
  }
  const deps = { ...(miniPkg.dependencies || {}), ...(miniPkg.devDependencies || {}) };
  if (!deps["@dcloudio/uni-app"]) missing.push("apps/mini/package.json 未锁定 @dcloudio/uni-app 依赖");
  const notices = readText("THIRD_PARTY_NOTICES.md");
  if (!notices.includes("@dcloudio/uni-app")) missing.push("THIRD_PARTY_NOTICES.md 未含 @dcloudio/uni-app（引入后需重跑 npm run notices:gen）");
  const legal = filesWithPrefix("03-legal-confirm-");
  if (!legal.length) missing.push(`缺 ${ATT}/03-legal-confirm-*（法务对许可/Runtime 闭源/仅 DCloud 官方打包的书面确认）`);
  if (pluginRowsFilled() === 0) missing.push("03-uni-app许可与插件核查.md 的插件清单表仍为空（待填）");
  return { pass: missing.length === 0, missing, found: legal };
}

function item4() {
  const missing = [];
  for (const [prefix, label] of [
    ["04-legal-confirm-", "法务确认（SeaweedFS Apache-2.0 许可文本 / COS 服务条款）"],
    ["04-quote-", "报价或费用截图（选 COS 时为腾讯云报价/资源包；选 SeaweedFS 时为服务器成本说明）"],
    ["04-tech-signoff-", "技术负责人签字确认选型结论"],
  ]) {
    if (!filesWithPrefix(prefix).length) missing.push(`缺 ${ATT}/${prefix}*（${label}）`);
  }
  const adr = readText("docs/adr/0008-对象存储选型-SeaweedFS与云COS.md");
  if (!adr) missing.push("docs/adr/0008-对象存储选型-SeaweedFS与云COS.md 不存在");
  else if (adr.includes("待签")) missing.push("ADR 0008 仍标「待签」，签字后需更新状态/决策人");
  return { pass: missing.length === 0, missing, found: [] };
}

function item5() {
  const dir = join(ROOT, "apps/api/test/fixtures");
  const all = existsSync(dir) ? readdirSync(dir) : [];
  const samples = all.filter((n) => /^factory-[abc]-.+\.xlsx$/i.test(n)).sort();
  const missing = [];
  const found = [];
  const pii = [];
  for (const x of ["a", "b", "c"]) {
    const hit = samples.filter((n) => new RegExp(`^factory-${x}-`, "i").test(n));
    if (!hit.length) {
      missing.push(`apps/api/test/fixtures/ 缺 factory-${x}-<YYYYMM>.xlsx（真实脱敏样本）`);
      continue;
    }
    for (const n of hit) {
      const meta = join(dir, n.replace(/\.xlsx$/i, ".meta.md"));
      if (!existsSync(meta)) {
        missing.push(`缺 ${n.replace(/\.xlsx$/i, ".meta.md")}（来源/行数/脏点/脱敏方式/经办人）`);
      } else {
        found.push(n);
      }
      const text = xlsxText(join(dir, n));
      const ids = [...new Set(text.match(ID_RE) || [])];
      const phones = [...new Set(text.match(PHONE_RE) || [])];
      if (ids.length) pii.push(`${n}: 疑似完整身份证号 ${ids.length} 个（如 ${ids[0].slice(0, 6)}…）`);
      if (phones.length) pii.push(`${n}: 疑似手机号 ${phones.length} 个`);
    }
  }
  if (pii.length) missing.push(...pii);
  return { pass: missing.length === 0, missing, found };
}

const items = [
  [1, "人社局咨询记录 + 律师书面意见", item1],
  [2, "微信认证 + 商户号费率截图", item2],
  [3, "uni-app 许可与插件核查", item3],
  [4, "对象存储选型留证", item4],
  [5, "3 家工厂真实脏 Excel 样本", item5],
];

console.log("W0 复验核对（依据 docs/W0留证与验收.md 第四节；只读检查，不改文件）\n");
let passed = 0;
for (const [id, title, fn] of items) {
  const r = fn();
  if (r.pass) passed++;
  console.log(`[${r.pass ? "OK" : "NO"}] ${id}. ${title}`);
  if (r.found.length) console.log(`       已找到：${r.found.join("、")}`);
  for (const m of r.missing) console.log(`       待补：${m}`);
}
console.log(`\n合计：${passed} / ${items.length} 项通过 → W0 复验${passed === items.length ? "通过" : "未通过"}`);
console.log("回填后复跑：npm run w0:check（回填表：docs/w0-evidence/复验回填表.md）");
process.exit(passed === items.length ? 0 : 1);
