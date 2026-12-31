// apps/api/test/unit/w3-import-fixtures.ts —— W3 导入单测共用夹具：内存 FakeRepo、上传/表单辅助与最小 xlsx 构造
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { expect } from "vitest";
import { AppError, ROLE_PERMS, RoleCode } from "@wl/shared";
import { runWithContext, type RequestContext } from "../../src/common/tenant-context.js";
import {
  ImportPreviewFormDto,
  ImportSubmitFormDto,
  type ImportBatchSummary,
} from "../../src/modules/timesheet/import/dto/import.dto.js";
import type {
  ImportedBatchInput,
  ImportRepository,
  RejectedBatchInput,
  WorkerRef,
} from "../../src/modules/timesheet/import/import.repository.js";
import { ImportService } from "../../src/modules/timesheet/import/import.service.js";
import type { UploadedXlsx } from "../../src/modules/timesheet/import/xlsx-reader.js";

export const TENANT_ID = "11111111-1111-4111-8111-111111111111";
export const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const SUPPLIER_ID = "33333333-3333-4333-8333-333333333333";
export const CTX: RequestContext = {
  tenantId: TENANT_ID,
  userId: USER_ID,
  roleCodes: [...(ROLE_PERMS[RoleCode.FACTORY_ADMIN] ?? [])],
  requestId: "req-1",
  sessionId: "sess-1",
};

export function run<T>(fn: () => Promise<T>): Promise<T> {
  return runWithContext(CTX, fn);
}

export function fixtureBuffer(name: string): Buffer {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)));
}

export function uploadBuffer(originalname: string, buffer: Buffer): UploadedXlsx {
  return { originalname, buffer, size: buffer.length };
}

export function upload(name: string): UploadedXlsx {
  return uploadBuffer(name, fixtureBuffer(name));
}

export function previewForm(over: Record<string, string> = {}): ImportPreviewFormDto {
  return ImportPreviewFormDto.parse({ supplierId: SUPPLIER_ID, period: "2026-01", ...over });
}

export function submitForm(over: Record<string, string> = {}): ImportSubmitFormDto {
  return ImportSubmitFormDto.parse({ supplierId: SUPPLIER_ID, period: "2026-01", rateCents: "2200", ...over });
}

export async function caught(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    return e as AppError;
  }
  throw new Error("expected AppError");
}

/** 内存仓库：按与 ImportRepository 相同的方法签名记录调用（不碰 DB）。 */
export class FakeRepo {
  supplierOk = true;
  workers: WorkerRef[] = [];
  batches: ImportBatchSummary[] = [];
  savedRejected: RejectedBatchInput[] = [];
  savedImported: ImportedBatchInput[] = [];
  private seq = 0;
  private readonly shaByBatch = new Map<string, string>();

  supplierExists(): Promise<boolean> {
    return Promise.resolve(this.supplierOk);
  }

  listWorkers(): Promise<WorkerRef[]> {
    return Promise.resolve(this.workers);
  }

  findBatchBySha(sha: string): Promise<ImportBatchSummary | null> {
    return Promise.resolve(this.batches.find((b) => this.shaByBatch.get(b.batchId) === sha) ?? null);
  }

  findImportedBatch(supplierId: string, period: string): Promise<ImportBatchSummary | null> {
    const hit = this.batches.find((b) => b.status === "IMPORTED" && b.supplierId === supplierId && b.period === period);
    return Promise.resolve(hit ?? null);
  }

  findBatchById(batchId: string): Promise<ImportBatchSummary | null> {
    return Promise.resolve(this.batches.find((b) => b.batchId === batchId) ?? null);
  }

  saveRejectedBatch(input: RejectedBatchInput): Promise<ImportBatchSummary> {
    const batchId = `batch-${String(++this.seq)}`;
    const summary: ImportBatchSummary = {
      batchId,
      status: "REJECTED",
      period: input.period,
      supplierId: input.supplierId,
      totalRows: input.totalRows,
      importedRows: 0,
      ignoredRows: input.ignoredRows,
      errorRows: input.errorRows,
      errors: input.errors,
    };
    this.savedRejected.push(input);
    this.batches.push(summary);
    this.shaByBatch.set(batchId, input.fileSha256);
    return Promise.resolve(summary);
  }

  saveImportedBatch(input: ImportedBatchInput): Promise<ImportBatchSummary> {
    const batchId = `batch-${String(++this.seq)}`;
    const summary: ImportBatchSummary = {
      batchId,
      status: "IMPORTED",
      period: input.period,
      supplierId: input.supplierId,
      totalRows: input.totalRows,
      importedRows: input.rows.length,
      ignoredRows: input.ignoredRows,
      errorRows: 0,
      errors: [],
    };
    this.savedImported.push(input);
    this.batches.push(summary);
    this.shaByBatch.set(batchId, input.fileSha256);
    return Promise.resolve(summary);
  }
}

export function makeService(): { service: ImportService; repo: FakeRepo } {
  const repo = new FakeRepo();
  return { service: new ImportService(repo as unknown as ImportRepository), repo };
}

// ── 测试用最小 xlsx（node:zlib 写 OOXML + 最小 ZIP，与模板 v1 同结构）────────
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    const b = buf[i] ?? 0;
    c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: string;
  data: Buffer;
}

const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

function zipHeader(e: ZipEntry, comp: Buffer, crc: number, offset: number, central: boolean): Buffer {
  const name = Buffer.from(e.name, "utf8");
  const h = Buffer.alloc((central ? 46 : 30) + name.length);
  if (central) {
    h.writeUInt32LE(0x02014b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(20, 6);
    h.writeUInt16LE(0x0800, 8);
    h.writeUInt16LE(8, 10);
    h.writeUInt16LE(DOS_DATE, 14);
    h.writeUInt32LE(crc, 16);
    h.writeUInt32LE(comp.length, 20);
    h.writeUInt32LE(e.data.length, 24);
    h.writeUInt16LE(name.length, 28);
    h.writeUInt32LE(offset, 42);
    name.copy(h, 46);
    return h;
  }
  h.writeUInt32LE(0x04034b50, 0);
  h.writeUInt16LE(20, 4);
  h.writeUInt16LE(0x0800, 6);
  h.writeUInt16LE(8, 8);
  h.writeUInt16LE(DOS_DATE, 12);
  h.writeUInt32LE(crc, 14);
  h.writeUInt32LE(comp.length, 18);
  h.writeUInt32LE(e.data.length, 22);
  h.writeUInt16LE(name.length, 26);
  name.copy(h, 30);
  return h;
}

function zipEntries(entries: readonly ZipEntry[]): Buffer {
  const parts: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const comp = deflateRawSync(e.data);
    const crc = crc32(e.data);
    const local = zipHeader(e, comp, crc, offset, false);
    parts.push(local, comp);
    centrals.push(zipHeader(e, comp, crc, offset, true));
    offset += local.length + comp.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuf, eocd]);
}

function escXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function cellXml(value: string | number, ref: string): string {
  if (typeof value === "number") return `<c r="${ref}" t="n"><v>${String(value)}</v></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escXml(value)}</t></is></c>`;
}

function sheetXml(rows: ReadonlyArray<ReadonlyArray<string | number | null>>): string {
  const body = rows
    .map((cells, i) => {
      const r = String(i + 1);
      const cs = cells
        .map((v, j) => (v === null ? "" : cellXml(v, `${String.fromCharCode(65 + j)}${r}`)))
        .join("");
      return `<row r="${r}">${cs}</row>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
}

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>';
const ROOT_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
const WORKBOOK_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>';

/** 构造单 sheet 的最小 xlsx（第 1 行即表头，字符串 inlineStr / 数值 t="n"）。 */
export function buildXlsx(rows: ReadonlyArray<ReadonlyArray<string | number | null>>, sheetName = "工时导入"): Buffer {
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  return zipEntries([
    { name: "[Content_Types].xml", data: Buffer.from(CONTENT_TYPES, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(ROOT_RELS, "utf8") },
    { name: "xl/workbook.xml", data: Buffer.from(workbook, "utf8") },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(WORKBOOK_RELS, "utf8") },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(sheetXml(rows), "utf8") },
  ]);
}

export const CLEAN_ROWS: ReadonlyArray<ReadonlyArray<string | number | null>> = [
  ["姓名", "身份证号", "工作日期", "工时", "单价", "备注"],
  ["张三", "110101199001011234", "2026-01-05", 8, 22, null],
  ["王五", "110101199001015678", "2026-01-06", "7.5", null, null],
];

export const CLEAN_MAPPING = {
  name: { column: "A", header: "姓名" },
  idNo: { column: "B", header: "身份证号" },
  workDate: { column: "C", header: "工作日期" },
  hours: { column: "D", header: "工时" },
  rate: { column: "E", header: "单价" },
  remark: { column: "F", header: "备注" },
};
