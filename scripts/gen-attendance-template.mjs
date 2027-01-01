// scripts/gen-attendance-template.mjs —— 生成考勤导入模板 v1（零新增依赖：node:zlib 写最小 OOXML；D9 方案 A）
// 用法：npm run template:gen:attendance
// 产物：apps/api/resources/templates/attendance-import-v1.xlsx（入版本库，接口 GET /v1/recon/attendance/template 直接下发）
// 结构：
//   - sheet1「考勤导入」：第 1 行即表头 5 列（A 姓名 / B 身份证号 / C 工作日期 / D 班次 / E 工时），无数据行；
//   - sheet2「填写说明」：填写要求 + 示例行（示例只放说明页，避免用户直接导入模板时把示例当数据）。
// 口径见 docs/W4差异比对设计方案.md D9；改模板列请同步 attendance-template.ts 列定义与版本号。
import { deflateRawSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = join(root, "apps/api/resources/templates");
const OUT_FILE = join(OUT_DIR, "attendance-import-v1.xlsx");

const HEADERS = ["姓名", "身份证号", "工作日期", "班次", "工时"];

const NOTES = [
  "考勤导入模板 v1 填写说明",
  "1. 第 1 行表头请勿修改或删除；从第 2 行开始逐行填写（「考勤导入」工作表）。",
  "2. 姓名必填；身份证号选填（用于匹配 / 自动建档工人），未填时按「姓名 + 供应商」匹配已建档工人。",
  "3. 工作日期支持 2026-01-05、2026/1/5、20260105、1月5日 等写法，且必须落在导入所选账期内。",
  "4. 班次必填，如 白班 / 夜班 / DAY / NIGHT，最长 16 个字符。",
  "5. 工时为 0.5 的整数倍，范围 0.5—24 小时；请填写数字（如 8 或 7.5）。",
  "6. 每行一条「工人 + 日期」考勤记录；同一工人同一天只能出现一次；合计 / 备注行会被忽略。",
  "7. 以下为示例（仅示意，请勿把说明页当数据导入）：",
  HEADERS,
  ["示例：张三", "110101199001011234", "2026-01-05", "白班", 8],
  ["示例：李四", null, "2026-01-06", "夜班", 7.5],
];

/** 列号（1-based）→ 列字母：1→A，27→AA。 */
function colLetter(n) {
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** rows: 二维数组（元素为 string | number | null；字符串行自动视为单列）；数值单元写 t="n"，文本写 inlineStr。 */
function sheetXml(rows) {
  const body = rows
    .map((row, i) => {
      const cells = Array.isArray(row) ? row : [row];
      const r = i + 1;
      const cs = cells
        .map((v, j) => {
          if (v === null || v === undefined || v === "") return "";
          const ref = `${colLetter(j + 1)}${r}`;
          if (typeof v === "number") return `<c r="${ref}" t="n"><v>${v}</v></c>`;
          return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
        })
        .join("");
      return `<row r="${r}">${cs}</row>`;
    })
    .join("");
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${body}</sheetData>` +
    "</worksheet>"
  );
}

const contentTypes =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  "</Types>";

const rootRels =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
  "</Relationships>";

const workbook =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  '<sheets>' +
  '<sheet name="考勤导入" sheetId="1" r:id="rId1"/>' +
  '<sheet name="填写说明" sheetId="2" r:id="rId2"/>' +
  "</sheets></workbook>";

const workbookRels =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
  "</Relationships>";

// ── 最小 ZIP 写入（deflate，UTF-8 文件名）────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zip(entries) {
  // 固定时间戳（2026-01-01 00:00），重复生成字节稳定，避免无意义 diff
  const time = 0;
  const date = ((2026 - 1980) << 9) | (1 << 5) | 1;
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const raw = Buffer.from(data, "utf8");
    const comp = deflateRawSync(raw);
    const crc = crc32(raw);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // flags: UTF-8 name
    local.writeUInt16LE(8, 8); // method: deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    locals.push(local, comp);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk start
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);

    offset += local.length + comp.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

const files = [
  { name: "[Content_Types].xml", data: contentTypes },
  { name: "_rels/.rels", data: rootRels },
  { name: "xl/workbook.xml", data: workbook },
  { name: "xl/_rels/workbook.xml.rels", data: workbookRels },
  { name: "xl/worksheets/sheet1.xml", data: sheetXml([HEADERS]) },
  { name: "xl/worksheets/sheet2.xml", data: sheetXml(NOTES) },
];

mkdirSync(OUT_DIR, { recursive: true });
const out = zip(files);
writeFileSync(OUT_FILE, out);
console.log(`已生成 ${OUT_FILE}（${files.length} 个部件，${out.length} 字节）`);
