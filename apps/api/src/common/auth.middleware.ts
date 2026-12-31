// apps/api/src/common/auth.middleware.ts —— 认证 → 租户上下文（P6 第 1 步）
import { Inject, Injectable, Optional, type NestMiddleware } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { AppError, ROLE_PERMS, type RoleCode } from "@wl/shared";
import { loadConfig } from "./config.js";
import { assertCsrf, readCookie, SESSION_COOKIE } from "./session-cookie.js";
import { InMemorySessionStore, SESSION_STORE, type SessionStore } from "./session-store.js";
import { verifyTicket } from "./session-ticket.js";
import { runWithContext, type RequestContext } from "./tenant-context.js";

export { InMemorySessionStore, SESSION_STORE, type SessionStore };

export interface AuthRequest {
  headers?: Record<string, string | undefined>;
  method?: string;
}

function extractToken(header: string | undefined, cookie: string | undefined): string {
  if (header?.startsWith("Bearer ")) return header.slice(7).trim();
  const fromCookie = readCookie(cookie, SESSION_COOKIE);
  if (fromCookie) return fromCookie;
  throw new AppError("AUTH_REQUIRED", 401);
}

@Injectable()
export class AuthMiddleware implements NestMiddleware {
  // SessionStore 是接口（运行时擦除为 Object），tsc 发出 design:paramtypes 后 Nest 会解析失败；
  // 用 @Inject + @Optional，容器缺省注入 undefined 时回落到默认的内存实现（单测仍可直接传 store）。
  constructor(
    @Optional() @Inject(SESSION_STORE)
    private readonly sessions: SessionStore = new InMemorySessionStore(),
  ) {}

  async use(req: AuthRequest, _res: unknown, next: () => void): Promise<void> {
    const headers = req.headers ?? {};
    assertCsrf(headers, req.method);
    const token = extractToken(headers.authorization, headers.cookie);
    const payload = verifyTicket(token, loadConfig(process.env).JWT_SECRET);
    await this.sessions.assertBinding(payload.sessionId, payload.userId);
    if (await this.sessions.isRevoked(payload.sessionId)) throw new AppError("AUTH_REVOKED", 401);
    // tenantId 只从已签名 token 取；body/query/header 中的 tenant_id 一律忽略（T-12）
    const roleCodes = payload.roles.flatMap((r: RoleCode) => [...(ROLE_PERMS[r] ?? [])]);
    const c: RequestContext = {
      tenantId: payload.tenantId,
      userId: payload.userId,
      roleCodes,
      requestId: randomUUID(),
      sessionId: payload.sessionId,
    };
    runWithContext(c, next);
  }
}
