// apps/api/test/unit/l6-hardening.test.ts —— L6 登录限流（内存 / Redis 存储 / 降级）与安全事件载荷
import { describe, expect, it } from "vitest";
import { AppError } from "@wl/shared";
import {
  InMemoryRateLimitStore,
  LoginRateLimiter,
  LoginRateLimitMiddleware,
  RedisRateLimitStore,
  createRateLimitStore,
  type RateLimitStore,
  type RedisEvalClient,
} from "../../src/common/login-rate-limit.js";
import { securityPayloadHash } from "../../src/common/security-event.js";

function fakeRedis(replies: unknown[]): {
  client: RedisEvalClient;
  calls: Array<{ script: string; numkeys: number; args: Array<string | number> }>;
} {
  const calls: Array<{ script: string; numkeys: number; args: Array<string | number> }> = [];
  const client: RedisEvalClient = {
    eval: (script, numkeys, ...args) => {
      calls.push({ script, numkeys, args });
      return Promise.resolve(replies.shift() ?? [1, 0]);
    },
  };
  return { client, calls };
}

describe("L6 登录限流（滑动窗口）", () => {
  it("窗口内前 limit 次放行，超阈值拒绝并给出 retryAfterSeconds", () => {
    const limiter = new LoginRateLimiter(3, 60_000);
    const now = 1_000_000;
    expect(limiter.check("ip:/v1/auth/wechat", now).allowed).toBe(true);
    expect(limiter.check("ip:/v1/auth/wechat", now + 1_000).allowed).toBe(true);
    expect(limiter.check("ip:/v1/auth/wechat", now + 2_000).allowed).toBe(true);
    const blocked = limiter.check("ip:/v1/auth/wechat", now + 3_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("窗口滑过旧请求后恢复放行；不同 IP / 路由互不影响", () => {
    const limiter = new LoginRateLimiter(1, 1_000);
    const t0 = 2_000_000;
    expect(limiter.check("a:/v1/auth/wechat", t0).allowed).toBe(true);
    expect(limiter.check("a:/v1/auth/wechat", t0 + 500).allowed).toBe(false);
    expect(limiter.check("b:/v1/auth/wechat", t0 + 500).allowed).toBe(true);
    expect(limiter.check("a:/v1/auth/session", t0 + 500).allowed).toBe(true);
    expect(limiter.check("a:/v1/auth/wechat", t0 + 1_001).allowed).toBe(true);
  });

  it("中间件超过阈值抛 429 RATE_LIMITED（异步）", async () => {
    const prev = process.env.LOGIN_RATE_LIMIT_PER_MIN;
    process.env.LOGIN_RATE_LIMIT_PER_MIN = "2";
    try {
      const mw = new LoginRateLimitMiddleware(new InMemoryRateLimitStore());
      const req = { ip: "127.0.0.1", originalUrl: "/v1/auth/wechat", url: "/v1/auth/wechat" };
      await mw.use(req, undefined, () => undefined);
      await mw.use(req, undefined, () => undefined);
      await expect(mw.use(req, undefined, () => undefined)).rejects.toMatchObject({
        code: "RATE_LIMITED",
        httpStatus: 429,
      });
    } finally {
      process.env.LOGIN_RATE_LIMIT_PER_MIN = prev ?? "20";
    }
  });
});

describe("L6 登录限流（Redis 共享窗口与降级）", () => {
  it("Redis 存储用 Lua 原子脚本记 key，并把毫秒重试时间换算为秒", async () => {
    const { client, calls } = fakeRedis([[1, 0], [0, 45_000], [0, 120]]);
    const store = new RedisRateLimitStore("redis://127.0.0.1:6379", client);
    expect(await store.hit("1.2.3.4:/v1/auth/wechat", 20, 60_000)).toEqual({ allowed: true, retryAfterSeconds: 0 });
    expect(await store.hit("1.2.3.4:/v1/auth/wechat", 20, 60_000)).toEqual({
      allowed: false,
      retryAfterSeconds: 45,
    });
    expect(await store.hit("1.2.3.4:/v1/auth/wechat", 20, 60_000)).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
    });
    const first = calls[0];
    expect(first?.numkeys).toBe(1);
    expect(first?.args.slice(0, 2)).toEqual(["wl:rl:1.2.3.4:/v1/auth/wechat", 60_000]);
    expect(first?.args[2]).toBe(20);
    expect(first?.script).toContain("ZREMRANGEBYSCORE");
    expect(first?.script).toContain("ZADD");
  });

  it("Redis 不可用时降级为进程内限流，仍能拦住超阈值请求", async () => {
    const prev = process.env.LOGIN_RATE_LIMIT_PER_MIN;
    process.env.LOGIN_RATE_LIMIT_PER_MIN = "2";
    try {
      const broken: RateLimitStore = { hit: () => Promise.reject(new Error("redis down")) };
      const mw = new LoginRateLimitMiddleware(broken);
      const req = { ip: "10.0.0.1", originalUrl: "/v1/auth/session", url: "/v1/auth/session" };
      await mw.use(req, undefined, () => undefined);
      await mw.use(req, undefined, () => undefined);
      await expect(mw.use(req, undefined, () => undefined)).rejects.toBeInstanceOf(AppError);
    } finally {
      process.env.LOGIN_RATE_LIMIT_PER_MIN = prev ?? "20";
    }
  });

  it("RATE_LIMIT_STORE=memory 选内存实现，默认选 Redis 实现", () => {
    expect(createRateLimitStore({ RATE_LIMIT_STORE: "memory" })).toBeInstanceOf(InMemoryRateLimitStore);
    expect(createRateLimitStore({})).toBeInstanceOf(RedisRateLimitStore);
  });
});

describe("L5 安全事件载荷摘要", () => {
  it("sha256 64 位十六进制，不含原文", () => {
    const h = securityPayloadHash({ hoursHalfStep: 10 });
    expect(h).toMatch(/^[a-f0-9]{64}$/);
    expect(h).not.toContain("hoursHalfStep");
    expect(securityPayloadHash(undefined)).toHaveLength(64);
  });
});
