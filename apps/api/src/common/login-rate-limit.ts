// apps/api/src/common/login-rate-limit.ts —— L6 登录限流（按 IP + 路由滑动窗口，Redis 共享计数）
// 只作用于 /v1/auth/session 与 /v1/auth/wechat；超过阈值返回 429 RATE_LIMITED。
// 默认 Redis 滑动窗口（ZSET + Lua 原子执行，多副本/重启共享同一窗口）；
// RATE_LIMIT_STORE=memory 仅本地单测使用；Redis 不可用时降级为进程内窗口并打日志（保证可用性）。
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type NestMiddleware,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { AppError } from "@wl/shared";

export const RATE_LIMIT_STORE = Symbol.for("wl.common.rate-limit-store");
export const DEFAULT_LOGIN_RATE_LIMIT = 20;
export const DEFAULT_LOGIN_RATE_WINDOW_MS = 60_000;
const KEY_PREFIX = "wl:rl:";

export interface RateLimitVerdict {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RateLimitStore {
  /** 记录一次命中并返回是否放行；limit 与 windowMs 由调用方按环境配置传入。 */
  hit(key: string, limit: number, windowMs: number): Promise<RateLimitVerdict>;
}

/** 纯逻辑滑动窗口，供中间件降级路径与单测共用。 */
export class LoginRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly defaultLimit: number = DEFAULT_LOGIN_RATE_LIMIT,
    private readonly defaultWindowMs: number = DEFAULT_LOGIN_RATE_WINDOW_MS,
  ) {}

  check(
    key: string,
    now: number = Date.now(),
    limit: number = this.defaultLimit,
    windowMs: number = this.defaultWindowMs,
  ): RateLimitVerdict {
    const cutoff = now - windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length >= limit) {
      const oldest = recent[0] ?? now;
      this.hits.set(key, recent);
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)),
      };
    }
    recent.push(now);
    this.hits.set(key, recent);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  reset(): void {
    this.hits.clear();
  }
}

/** 仅本地单测/Redis 降级使用；不跨进程、不持久化。 */
export class InMemoryRateLimitStore implements RateLimitStore {
  private readonly limiter = new LoginRateLimiter();

  hit(key: string, limit: number, windowMs: number): Promise<RateLimitVerdict> {
    return Promise.resolve(this.limiter.check(key, Date.now(), limit, windowMs));
  }
}

/** Redis 原子滑动窗口：清理过期成员 → 计数 → 未超限则记入并续期；返回 {allowed, retryMs}。 */
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local member = ARGV[3]
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retry = window
  if oldest[2] then
    retry = tonumber(oldest[2]) + window - now
  end
  if retry < 1 then retry = 1 end
  return {0, retry}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, 0}
`;

export interface RedisEvalClient {
  eval(script: string, numkeys: number, ...args: Array<string | number>): Promise<unknown>;
}

/**
 * Redis 共享限流存储：key = `wl:rl:<ip>:<路由>`，ZSET 成员为 `<毫秒时间戳>:<随机串>`。
 * 连接在模块初始化时建立（onModuleInit），请求路径上不等待连接：未就绪时命令立即失败并由中间件降级。
 */
export class RedisRateLimitStore implements RateLimitStore, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("LoginRateLimit");
  private client: Redis | undefined;
  private lastErrorLogAt = 0;

  constructor(
    private readonly url: string | undefined,
    private readonly injected?: RedisEvalClient,
    private readonly keyPrefix: string = KEY_PREFIX,
  ) {}

  onModuleInit(): void {
    if (this.injected) return;
    try {
      this.ensureClient();
    } catch (err) {
      this.logError(err);
    }
  }

  onModuleDestroy(): void {
    this.client?.disconnect();
    this.client = undefined;
  }

  private ensureClient(): RedisEvalClient {
    if (this.injected) return this.injected;
    if (!this.url) {
      throw new Error("RATE_LIMIT_REDIS_URL_MISSING: RATE_LIMIT_STORE=redis 时必须配置 REDIS_URL");
    }
    if (!this.client) {
      this.client = new Redis(this.url, {
        enableOfflineQueue: false, // Redis 不可用时立即失败并降级，不阻塞登录请求
        maxRetriesPerRequest: 1,
        connectTimeout: 2_000,
        retryStrategy: (times: number) => Math.min(times * 200, 2_000),
      });
      this.client.on("error", (err: Error) => {
        this.logError(err);
      });
    }
    return this.client;
  }

  private logError(err: unknown): void {
    const now = Date.now();
    if (now - this.lastErrorLogAt < 30_000) return;
    this.lastErrorLogAt = now;
    const msg = err instanceof Error ? err.message : String(err);
    this.logger.warn(`RATE_LIMIT_REDIS_UNAVAILABLE: ${msg}（限流降级为进程内窗口）`);
  }

  async hit(key: string, limit: number, windowMs: number): Promise<RateLimitVerdict> {
    const client = this.ensureClient();
    const member = `${Date.now().toString()}:${randomUUID()}`;
    let raw: unknown;
    try {
      raw = await client.eval(SLIDING_WINDOW_LUA, 1, this.keyPrefix + key, windowMs, limit, member);
    } catch (err) {
      this.logError(err);
      throw err;
    }
    const arr = Array.isArray(raw) ? raw : [];
    const allowed = Number(arr[0] ?? 1) === 1;
    if (allowed) return { allowed: true, retryAfterSeconds: 0 };
    const retryMs = Number(arr[1] ?? windowMs);
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryMs / 1000)) };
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

/** 默认 Redis（多副本共享）；仅 RATE_LIMIT_STORE=memory 时用进程内实现（本地单测）。 */
export function createRateLimitStore(env: NodeJS.ProcessEnv = process.env): RateLimitStore {
  if (env.RATE_LIMIT_STORE === "memory") return new InMemoryRateLimitStore();
  return new RedisRateLimitStore(env.REDIS_URL);
}

@Injectable()
export class LoginRateLimitMiddleware implements NestMiddleware {
  private readonly limit = limitFromEnv();
  private readonly fallback = new InMemoryRateLimitStore();
  private readonly logger = new Logger("LoginRateLimit");
  private readonly store: RateLimitStore;
  private lastFallbackLogAt = 0;

  constructor(@Optional() @Inject(RATE_LIMIT_STORE) store?: RateLimitStore) {
    this.store = store ?? createRateLimitStore();
  }

  async use(req: RateLimitRequest, _res: unknown, next: () => void): Promise<void> {
    const ip = req.ip ?? req.socket?.remoteAddress ?? "unknown";
    const path = (req.originalUrl ?? req.url ?? "").split("?")[0] ?? "";
    const key = `${ip}:${path}`;
    let verdict: RateLimitVerdict;
    try {
      verdict = await this.store.hit(key, this.limit, DEFAULT_LOGIN_RATE_WINDOW_MS);
    } catch (err) {
      this.logFallback(err);
      verdict = await this.fallback.hit(key, this.limit, DEFAULT_LOGIN_RATE_WINDOW_MS);
    }
    if (!verdict.allowed) throw new AppError("RATE_LIMITED", 429);
    next();
  }

  private logFallback(err: unknown): void {
    const now = Date.now();
    if (now - this.lastFallbackLogAt < 30_000) return;
    this.lastFallbackLogAt = now;
    const msg = err instanceof Error ? err.message : String(err);
    this.logger.warn(`RATE_LIMIT_STORE_FAILED: ${msg}（降级为进程内限流）`);
  }
}
