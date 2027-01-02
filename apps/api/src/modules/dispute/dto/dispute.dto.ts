// apps/api/src/modules/dispute/dto/dispute.dto.ts —— W6 证据上传/查询/签名 URL 契约（Zod，接口唯一事实源）
import { z } from "zod";
import type { DisputeStatus } from "@wl/shared";
import type {
  DisputeDiffSummary,
  DisputeListItem,
  DisputeView,
  EvidenceView,
} from "../dispute-records.js";

export const DisputeIdParamDto = z.object({ disputeId: z.uuid() });
export type DisputeIdParamDto = z.infer<typeof DisputeIdParamDto>;

const DISPUTE_STATUSES = ["OPEN", "EVIDENCE", "ESCALATED", "CLOSED"] as const;
const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** GET /v1/disputes（query 一律字符串，分页数字用 coerce）；supplierId 对 supplier 会话取绑定值。 */
export const DisputeListQueryDto = z.object({
  status: z.enum(DISPUTE_STATUSES).optional(),
  period: z.string().trim().regex(PERIOD_PATTERN, "账期格式须为 YYYY-MM").optional(),
  diffId: z.uuid().optional(),
  supplierId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type DisputeListQueryDto = z.infer<typeof DisputeListQueryDto>;

/** GET /v1/disputes/:disputeId/evidence/:evidenceId/url */
export const DisputeEvidenceUrlParamDto = z.object({ disputeId: z.uuid(), evidenceId: z.uuid() });
export type DisputeEvidenceUrlParamDto = z.infer<typeof DisputeEvidenceUrlParamDto>;

/** 服务层入参：控制器经 BindingService.resolveSupplierId 收紧（supplier 必有绑定值，工厂角色可空）。 */
export type ResolvedDisputeListQuery = Omit<DisputeListQueryDto, "supplierId"> & { supplierId?: string | undefined };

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

/** POST /v1/disputes/:disputeId/close：必填性与长度由服务层给出受控 reason（CLOSE_REMARK_REQUIRED / REMARK_TOO_LONG）。 */
export const CloseDisputeDto = z.object({
  closeRemark: z.string().optional(),
});
export type CloseDisputeDto = z.infer<typeof CloseDisputeDto>;

/** 关闭结果：只做状态闭环，不返回/不修改任何金额字段。 */
export interface CloseDisputeResult {
  disputeId: string;
  status: "CLOSED";
  diffId: string;
  diffResolved: boolean;
  closedAt: string;
}

/** GET /v1/disputes 分页信封（沿用 W4 分页字段：total/page/pageSize/items）。 */
export interface DisputeListResult {
  total: number;
  page: number;
  pageSize: number;
  items: DisputeListItem[];
}

/** GET /v1/disputes/:disputeId：争议主体 + diff 摘要 + 证据视图（无 objectKey）。 */
export interface DisputeDetailResult {
  dispute: DisputeView;
  diff: DisputeDiffSummary;
  evidence: EvidenceView[];
}

/** GET …/evidence/:evidenceId/url：≤600s 私有签名 URL。 */
export interface EvidenceUrlResult {
  url: string;
  expiresAt: string;
}
