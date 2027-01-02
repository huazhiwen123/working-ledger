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

/** 发票税号受控豁免路由（W7 D7，人工逐行复核 #12）：PUT /v1/billing/invoice-profile。 */
const INVOICE_PROFILE_SCAN = { method: "PUT", urlPart: "/v1/billing/invoice-profile" } as const;

/** W7 D7 受控豁免：taxNo 是合法业务字段，18 位统一社会信用代码会命中 18 位证件 PII 正则。
 *  对该路由的 JSON body，将 taxNo 字段统一替换为占位符后再跑 PII_PATTERNS / payloadHash；
 *  税号合法性（格式 + GB 32100 校验码）由 BillingService.putInvoiceProfile 严格校验，
 *  不通过 422 TAX_NO_INVALID、不落库（即「校验不通过按 422 返回」：占位替换保证非法 18 位串
 *  不会先被 PII 误拦成 400）；其余路由/字段照旧全量扫描，不受影响。 */
export function sanitizePiiScanBody(method: string, url: string, body: unknown): unknown {
  if (method.toUpperCase() !== INVOICE_PROFILE_SCAN.method || !url.includes(INVOICE_PROFILE_SCAN.urlPart)) {
    return body;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body) || !("taxNo" in body)) {
    return body;
  }
  const copy = { ...(body as Record<string, unknown>) };
  copy.taxNo = "TAXNO";
  return copy;
}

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
    const http = ctx.switchToHttp().getRequest<{
      method?: string;
      url?: string;
      originalUrl?: string;
      body?: unknown;
    }>();
    const method = http.method ?? "";
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next.handle();
    const url = http.originalUrl ?? http.url ?? "";
    const scannedBody = sanitizePiiScanBody(method, url, http.body);
    assertNoPii(scannedBody);
    const digest = payloadHash(scannedBody);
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
