// apps/api/test/unit/w6-dispute-evidence.test.ts —— 证据纯校验（大小 / MIME+魔数 / 条数 / sha 幂等 / key）
import { describe, expect, it } from "vitest";
import {
  evidenceObjectKey,
  MAX_EVIDENCE_BYTES,
  MAX_EVIDENCE_PER_DISPUTE,
  sha256Hex,
  validateEvidenceUpload,
} from "../../src/modules/dispute/dispute-evidence.js";
import { DISPUTE_ID, TENANT_ID } from "./w6-dispute-fixtures.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]);
const PDF = Buffer.from("%PDF-1.7\n%%EOF");

function reasonOf(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return (e as { detail?: { reason?: unknown } }).detail?.reason;
  }
  return "NO_ERROR";
}

describe("W6 证据格式与魔数", () => {
  it("四种白名单类型按魔数通过，扩展名与 key 不含原文件名", () => {
    const cases = [
      ["image/jpeg", JPEG, "jpg"],
      ["image/png", PNG, "png"],
      ["image/webp", WEBP, "webp"],
      ["application/pdf", PDF, "pdf"],
    ] as const;
    for (const [contentType, buffer, ext] of cases) {
      const res = validateEvidenceUpload({ buffer, contentType, existingCount: 0, duplicateSha: false });
      expect(res.extension).toBe(ext);
      expect(res.contentType).toBe(contentType);
      expect(res.sha256).toBe(sha256Hex(buffer));
      const key = evidenceObjectKey(TENANT_ID, DISPUTE_ID, res.sha256, res.extension);
      expect(key).toBe(`tenants/${TENANT_ID}/disputes/${DISPUTE_ID}/${res.sha256}.${ext}`);
      expect(key).not.toMatch(/photo|original|文件名/);
    }
  });

  it("空文件 / 非白名单 / 魔数不符 / 超 5MB 均 422 受控 reason", () => {
    expect(reasonOf(() => validateEvidenceUpload({
      buffer: Buffer.alloc(0), contentType: "application/pdf", existingCount: 0, duplicateSha: false,
    }))).toBe("EVIDENCE_FILE_REQUIRED");

    expect(reasonOf(() => validateEvidenceUpload({
      buffer: PDF, contentType: "text/plain", existingCount: 0, duplicateSha: false,
    }))).toBe("EVIDENCE_TYPE_INVALID");

    expect(reasonOf(() => validateEvidenceUpload({
      buffer: PDF, contentType: "image/jpeg", existingCount: 0, duplicateSha: false,
    }))).toBe("EVIDENCE_TYPE_INVALID");

    expect(reasonOf(() => validateEvidenceUpload({
      buffer: Buffer.concat([PDF, Buffer.alloc(MAX_EVIDENCE_BYTES)]),
      contentType: "application/pdf", existingCount: 0, duplicateSha: false,
    }))).toBe("EVIDENCE_TOO_LARGE");
  });
});

describe("W6 证据条数与 sha 幂等", () => {
  it("≤10 条允许，第 11 条拒绝；同 sha 重复上传不占条数", () => {
    expect(reasonOf(() => validateEvidenceUpload({
      buffer: PDF, contentType: "application/pdf", existingCount: 9, duplicateSha: false,
    }))).toBe("NO_ERROR");

    expect(reasonOf(() => validateEvidenceUpload({
      buffer: PDF, contentType: "application/pdf", existingCount: MAX_EVIDENCE_PER_DISPUTE, duplicateSha: false,
    }))).toBe("EVIDENCE_LIMIT_EXCEEDED");

    expect(reasonOf(() => validateEvidenceUpload({
      buffer: PDF, contentType: "application/pdf", existingCount: MAX_EVIDENCE_PER_DISPUTE, duplicateSha: true,
    }))).toBe("NO_ERROR");
  });
});
