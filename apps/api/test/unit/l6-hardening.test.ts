// apps/api/test/unit/l6-hardening.test.ts —— L6 登录限流与安全事件载荷
import { describe, expect, it } from "vitest";
import { AppError } from "@wl/shared";
import { LoginRateLimiter, LoginRateLimitMiddleware } from "../../src/common/login-rate-limit.js";
import { securityPayloadHash } from "../../src/common/security-event.js";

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

  it("中间件超过阈值抛 429 RATE_LIMITED", () => {
    const prev = process.env.LOGIN_RATE_LIMIT_PER_MIN;
    process.env.LOGIN_RATE_LIMIT_PER_MIN = "2";
    try {
      const mw = new LoginRateLimitMiddleware();
      const req = { ip: "127.0.0.1", originalUrl: "/v1/auth/wechat", url: "/v1/auth/wechat" };
      mw.use(req, undefined, () => undefined);
      mw.use(req, undefined, () => undefined);
      try {
        mw.use(req, undefined, () => undefined);
        throw new Error("should have thrown");
      } catch (e) {
        expect(e).toBeInstanceOf(AppError);
        expect(e).toMatchObject({ code: "RATE_LIMITED", httpStatus: 429 });
      }
    } finally {
      process.env.LOGIN_RATE_LIMIT_PER_MIN = prev ?? "20";
    }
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
