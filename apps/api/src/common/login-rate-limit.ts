// apps/api/src/common/login-rate-limit.ts —— L6 登录限流（按 IP + 路由滑动窗口）
// 只作用于 /v1/auth/session 与 /v1/auth/wechat；超过阈值返回 429 RATE_LIMITED。
import { Injectable, type NestMiddleware } from "@nestjs/common";
import { AppError } from "@wl/shared";

export const DEFAULT_LOGIN_RATE_LIMIT = 20;
export const DEFAULT_LOGIN_RATE_WINDOW_MS = 60_000;

/** 纯逻辑滑动窗口，供中间件与单测共用。 */
export class LoginRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number = DEFAULT_LOGIN_RATE_LIMIT,
    private readonly windowMs: number = DEFAULT_LOGIN_RATE_WINDOW_MS,
  ) {}

  check(key: string, now: number = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
    const cutoff = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length >= this.limit) {
      const oldest = recent[0] ?? now;
      this.hits.set(key, recent);
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000)) };
    }
    recent.push(now);
    this.hits.set(key, recent);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  reset(): void {
    this.hits.clear();
  }
}

export interface RateLimitRequest {
  ip?: string;
  originalUrl?: string;
  url?: string;
  socket?: { remoteAddress?: string };
}

function limitFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.LOGIN_RATE_LIMIT_PER_MIN ?? DEFAULT_LOGIN_RATE_LIMIT);
  return Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_LOGIN_RATE_LIMIT;
}

@Injectable()
export class LoginRateLimitMiddleware implements NestMiddleware {
  private readonly limiter = new LoginRateLimiter(limitFromEnv());

  use(req: RateLimitRequest, _res: unknown, next: () => void): void {
    const ip = req.ip ?? req.socket?.remoteAddress ?? "unknown";
    const path = (req.originalUrl ?? req.url ?? "").split("?")[0] ?? "";
    const verdict = this.limiter.check(`${ip}:${path}`);
    if (!verdict.allowed) throw new AppError("RATE_LIMITED", 429);
    next();
  }
}
