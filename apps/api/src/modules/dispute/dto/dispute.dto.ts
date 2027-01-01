// apps/api/src/modules/dispute/dto/dispute.dto.ts —— W6 证据上传契约（Zod，接口唯一事实源）
import { z } from "zod";
import type { DisputeStatus } from "@wl/shared";
import type { EvidenceView } from "../dispute-records.js";

export const DisputeIdParamDto = z.object({ disputeId: z.uuid() });
export type DisputeIdParamDto = z.infer<typeof DisputeIdParamDto>;

/** multipart 文本字段：remark 可选，≤200 字；PII 原文由 assertNoPii 拦截。 */
export const EvidenceUploadFormDto = z.object({
  remark: z.string().trim().max(200).optional(),
});
export type EvidenceUploadFormDto = z.infer<typeof EvidenceUploadFormDto>;

/** FileInterceptor memoryStorage 提供同名三字段；不读取/不保存 originalname。 */
export interface UploadedEvidence {
  readonly buffer: Buffer;
  readonly size: number;
  readonly mimetype: string;
}

export interface UploadEvidenceResult {
  disputeId: string;
  status: DisputeStatus;
  evidence: EvidenceView;
  evidenceCount: number;
}
