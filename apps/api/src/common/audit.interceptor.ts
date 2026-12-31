// apps/api/src/common/audit.interceptor.ts —— 人工逐行复核 #11
// 写操作自动审计：payload 只存 sha256 摘要，绝不记录 PII 原文；哈希链由数据库触发器保证。
import { createHash } from "node:crypto";
import {
  Inject,
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from "@nestjs/common";
import { from, switchMap, type Observable } from "rxjs";
import { AppError } from "@wl/shared";
import { PrismaService } from "./prisma.service.js";
import { tryContext } from "./tenant-context.js";

const PII_PATTERNS = [/\b[1-9]\d{16}[\dXx]\b/, /\b1[3-9]\d{9}\b/];

export function assertNoPii(body: unknown): void {
  const text = JSON.stringify(body ?? {});
  if (PII_PATTERNS.some((re) => re.test(text))) {
    throw new AppError("PII_IN_PAYLOAD", 400);
  }
}

export function payloadHash(body: unknown): string {
  return createHash("sha256").update(JSON.stringify(body ?? {})).digest("hex");
}

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const c = tryContext();
    if (!c) return next.handle();
    const http = ctx.switchToHttp().getRequest<{ method?: string; body?: unknown }>();
    const method = http.method ?? "";
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next.handle();
    assertNoPii(http.body);
    const digest = payloadHash(http.body);
    const action = `${method}:${ctx.getClass().name}.${ctx.getHandler().name}`;
    const requestId = c.requestId;

    return next.handle().pipe(
      switchMap((data) =>
        from(
          this.prisma.withTenant(async (tx) => {
            await tx.audit_log.create({
              data: {
                tenant_id: c.tenantId,
                actor_id: c.userId,
                action,
                resource_type: ctx.getClass().name,
                resource_id: requestId,
                payload_hash: digest,
                prev_hash: "GENESIS",
                hash: digest,
                request_id: requestId,
              },
            });
          }),
        ).pipe(switchMap(() => from([data]))),
      ),
    );
  }
}
