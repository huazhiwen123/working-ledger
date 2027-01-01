// apps/api/src/modules/dispute/dispute-evidence.ts —— 证据纯校验（零 DB / 零 IO）
import { createHash } from "node:crypto";
import { AppError } from "@wl/shared";

export const MAX_EVIDENCE_BYTES = 5 * 1024 * 1024;
export const MAX_EVIDENCE_PER_DISPUTE = 10;
export const MAX_EVIDENCE_REMARK_LENGTH = 200;

export const EVIDENCE_EXT_BY_TYPE = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
} as const;
export type EvidenceContentType = keyof typeof EVIDENCE_EXT_BY_TYPE;

export interface EvidenceUploadCheck {
  readonly buffer: Buffer;
  readonly contentType: string;
  readonly existingCount: number;
  /** 同一争议单下已存在相同 sha256 的证据（幂等，不占条数）。 */
  readonly duplicateSha: boolean;
}

export interface ValidatedEvidence {
  readonly sha256: string;
  readonly contentType: EvidenceContentType;
  readonly extension: string;
}

export function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const MAGIC_CHECKS: Readonly<Record<EvidenceContentType, (b: Buffer) => boolean>> = {
  "image/jpeg": (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/png": (b) => b.length >= PNG_MAGIC.length && b.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC),
  "image/webp": (b) =>
    b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP",
  "application/pdf": (b) => b.length >= 5 && b.toString("ascii", 0, 5) === "%PDF-",
};

/** 魔数校验：仅认 JPEG / PNG / WebP / PDF 文件头，拒绝扩展名或 content-type 伪造。 */
export function hasValidMagic(contentType: string, buffer: Buffer): boolean {
  const check = (MAGIC_CHECKS as Readonly<Record<string, (b: Buffer) => boolean>>)[contentType];
  return check === undefined ? false : check(buffer);
}

function validationFailed(reason: string, message: string): never {
  throw new AppError("VALIDATION_FAILED", 422, { reason, message });
}

/** 校验顺序：空文件 → 体积 → 类型魔数 → 条数（同 sha 幂等跳过条数上限）。 */
export function validateEvidenceUpload(input: EvidenceUploadCheck): ValidatedEvidence {
  const { buffer, contentType, existingCount, duplicateSha } = input;
  if (buffer.length === 0) validationFailed("EVIDENCE_FILE_REQUIRED", "请上传证据文件");
  if (buffer.length > MAX_EVIDENCE_BYTES) validationFailed("EVIDENCE_TOO_LARGE", "证据文件不得超过 5MB");
  const ext = (EVIDENCE_EXT_BY_TYPE as Readonly<Record<string, string>>)[contentType];
  if (ext === undefined || !hasValidMagic(contentType, buffer)) {
    validationFailed("EVIDENCE_TYPE_INVALID", "仅支持 JPEG / PNG / WebP / PDF 格式");
  }
  if (!duplicateSha && existingCount >= MAX_EVIDENCE_PER_DISPUTE) {
    validationFailed("EVIDENCE_LIMIT_EXCEEDED", "单个争议最多上传 10 条证据");
  }
  return { sha256: sha256Hex(buffer), contentType: contentType as EvidenceContentType, extension: ext };
}

/** 对象存储 key：不含原文件名，按租户/争议/sha256 定位（私有桶）。 */
export function evidenceObjectKey(tenantId: string, disputeId: string, sha256: string, ext: string): string {
  return `tenants/${tenantId}/disputes/${disputeId}/${sha256}.${ext}`;
}
