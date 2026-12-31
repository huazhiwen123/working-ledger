// apps/api/src/common/security-event.ts —— L5 安全事件（只增审计，不含 PII）
// 越权写等安全事件写入当前租户 audit_log（actor 为发起人）；哈希链由 03-triggers.sql 触发器保证。
import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "./prisma.service.js";
import { tryContext } from "./tenant-context.js";

export const SECURITY_ACTIONS = {
  /** 写操作命中不到本租户可见资源（跨租户写或不存在；不引入存在性探针，避免跨租户探测口子）。 */
  CROSS_TENANT_WRITE: "CROSS_TENANT_WRITE",
} as const;

export interface SecurityEventInput {
  action: (typeof SECURITY_ACTIONS)[keyof typeof SECURITY_ACTIONS];
  resourceType: string;
  resourceId: string;
  payload?: unknown;
}

export function securityPayloadHash(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload ?? {})).digest("hex");
}

@Injectable()
export class SecurityEventService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** 无租户上下文（未认证）时不写；写入失败不应掩盖原始业务错误，调用方负责兜底。 */
  async record(input: SecurityEventInput): Promise<void> {
    const c = tryContext();
    if (!c) return;
    const digest = securityPayloadHash(input.payload);
    await this.prisma.withTenant(async (tx) => {
      await tx.audit_log.create({
        data: {
          tenant_id: c.tenantId,
          actor_id: c.userId,
          action: input.action,
          resource_type: input.resourceType,
          resource_id: input.resourceId,
          payload_hash: digest,
          prev_hash: "GENESIS",
          hash: digest,
          request_id: c.requestId,
        },
      });
    });
  }
}
