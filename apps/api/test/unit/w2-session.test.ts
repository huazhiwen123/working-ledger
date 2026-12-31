// apps/api/test/unit/w2-session.test.ts —— W2 登录（Cookie / code2Session）、CSRF、会话与权限码
import { beforeAll, describe, expect, it } from "vitest";
import { AppError, PermCode, RoleCode, ROLE_PERMS } from "@wl/shared";
import { AuthMiddleware } from "../../src/common/auth.middleware.js";
import {
  assertCsrf, buildSessionCookies, clearSessionCookies,
  CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE,
} from "../../src/common/session-cookie.js";
import { InMemorySessionStore } from "../../src/common/session-store.js";
import { issueTicket, verifyTicket } from "../../src/common/session-ticket.js";
import { currentContext, runWithContext, type RequestContext } from "../../src/common/tenant-context.js";
import { AuthService, expandPerms, SESSION_TTL_SECONDS } from "../../src/modules/auth/auth.service.js";
import { InMemoryAuthRepository, toIdentity, type AuthLookupRow } from "../../src/modules/auth/auth.repository.js";
import { installTestEnv, TEST_JWT_SECRET } from "./test-env.js";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const USER_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OPEN_ID = "fake-openid-wx-code-1";

function setup(): { store: InMemorySessionStore; svc: AuthService } {
  const repo = new InMemoryAuthRepository();
  const store = new InMemorySessionStore();
  repo.register({ userId: USER_1, tenantId: TENANT_A, roles: [RoleCode.FACTORY_ADMIN], openId: OPEN_ID });
  return { store, svc: new AuthService(repo, store) };
}

function ctxFor(sessionId: string): RequestContext {
  return {
    tenantId: TENANT_A,
    userId: USER_1,
    roleCodes: expandPerms([RoleCode.FACTORY_ADMIN]),
    requestId: "req-1",
    sessionId,
  };
}

async function runWithToken(store: InMemorySessionStore, token: string): Promise<RequestContext | undefined> {
  let seen: RequestContext | undefined;
  await new AuthMiddleware(store).use(
    { headers: { authorization: `Bearer ${token}` } },
    undefined,
    () => { seen = currentContext(); },
  );
  return seen;
}

describe("W2 Cookie 属性与 CSRF", () => {
  beforeAll(installTestEnv);

  it("prod 会话 Cookie 带 HttpOnly/SameSite=Lax/Secure，登出 Cookie Max-Age=0", () => {
    const [session, csrf] = buildSessionCookies("tok", "csrf", 3600, true);
    expect(session).toBe(`${SESSION_COOKIE}=tok; HttpOnly; Path=/; SameSite=Lax; Max-Age=3600; Secure`);
    expect(csrf).toBe(`${CSRF_COOKIE}=csrf; Path=/; SameSite=Lax; Max-Age=3600; Secure`);
    const cleared = clearSessionCookies(false);
    expect(cleared[0]).toContain("Max-Age=0");
    expect(cleared[0]).toContain("HttpOnly");
  });

  it("Cookie 写请求缺/错 x-csrf-token 返回 403 CSRF_INVALID；正确或 GET 或 Bearer 放行", () => {
    const headers = { cookie: `${SESSION_COOKIE}=tok; ${CSRF_COOKIE}=csrf` };
    expect(() => { assertCsrf(headers, "PATCH"); }).toThrowError(AppError);
    try {
      assertCsrf({ ...headers, [CSRF_HEADER]: "wrong" }, "POST");
    } catch (e) {
      expect(e).toMatchObject({ code: "CSRF_INVALID", httpStatus: 403 });
    }
    expect(() => { assertCsrf({ ...headers, [CSRF_HEADER]: "csrf" }, "PATCH"); }).not.toThrow();
    expect(() => { assertCsrf(headers, "GET"); }).not.toThrow();
    expect(() => { assertCsrf({ authorization: "Bearer tok" }, "PATCH"); }).not.toThrow();
  });
});

describe("W2 登录与 Cookie 会话", () => {
  beforeAll(installTestEnv);

  it("账号登录返回 token + csrfToken，Cookie 可直接认证并得到租户上下文", async () => {
    const { store, svc } = setup();
    const session = await svc.createSession({ userId: USER_1 });
    expect(session.expiresInSeconds).toBe(SESSION_TTL_SECONDS);
    expect(session.csrfToken.length).toBeGreaterThanOrEqual(16);
    let seen: RequestContext | undefined;
    await new AuthMiddleware(store).use(
      { headers: { cookie: `${SESSION_COOKIE}=${session.token}` }, method: "GET" },
      undefined,
      () => { seen = currentContext(); },
    );
    expect(seen?.tenantId).toBe(TENANT_A);
    expect(seen?.roleCodes).toContain(PermCode.TIMESHEET_WRITE);
  });

  it("code2Session 登录：fake 端口换 openId → 身份目录 → 会话；未登记 openId 401", async () => {
    const { svc } = setup();
    const session = await svc.loginByWechat({ code: "wx-code-1" });
    const payload = verifyTicket(session.token, TEST_JWT_SECRET);
    expect(payload.tenantId).toBe(TENANT_A);
    expect(payload.userId).toBe(USER_1);
    await expect(svc.loginByWechat({ code: "unknown-code" })).rejects.toMatchObject({
      code: "AUTH_REQUIRED",
      httpStatus: 401,
    });
  });

  it("AUTH_DEV_LOGIN 关闭时开发登录入口返回 404 RESOURCE_NOT_FOUND", async () => {
    const { svc } = setup();
    const prev = process.env.AUTH_DEV_LOGIN;
    process.env.AUTH_DEV_LOGIN = "false";
    try {
      await expect(svc.createSession({ userId: USER_1 })).rejects.toMatchObject({
        code: "RESOURCE_NOT_FOUND",
        httpStatus: 404,
      });
    } finally {
      process.env.AUTH_DEV_LOGIN = prev ?? "true";
    }
  });
});

describe("W2 身份目录行映射（toIdentity，方案 A）", () => {
  const row = (over: Partial<AuthLookupRow> = {}): AuthLookupRow => ({
    tenant_id: TENANT_A,
    user_id: USER_1,
    role_codes: [RoleCode.FACTORY_ADMIN],
    tenant_status: "ACTIVE",
    ...over,
  });

  it("仅 1 行且租户 TRIAL/ACTIVE 才放行；0 行/多行/租户停用一律 null", () => {
    expect(toIdentity([])).toBeNull();
    expect(toIdentity([row(), row()])).toBeNull();
    expect(toIdentity([row({ tenant_status: "SUSPENDED" })])).toBeNull();
    expect(toIdentity([row({ tenant_status: "CLOSED" })])).toBeNull();
    expect(toIdentity([row({ tenant_status: "TRIAL" })])?.tenantId).toBe(TENANT_A);
  });

  it("角色白名单过滤：未知角色丢弃，全部非法得空集（默认拒绝）", () => {
    expect(toIdentity([row({ role_codes: [RoleCode.OPERATOR, "ghost_role"] })])?.roles).toEqual([RoleCode.OPERATOR]);
    expect(toIdentity([row({ role_codes: ["ghost_role"] })])?.roles).toEqual([]);
    expect(toIdentity([row({ role_codes: null })])?.roles).toEqual([]);
  });
});

describe("W2 登出、换绑与权限码", () => {
  beforeAll(installTestEnv);

  it("登出撤销会话：之后访问 401 AUTH_REVOKED", async () => {
    const { store, svc } = setup();
    const session = await svc.createSession({ userId: USER_1 });
    const { sessionId } = verifyTicket(session.token, TEST_JWT_SECRET);
    await runWithContext(ctxFor(sessionId), () => svc.logout());
    expect(await store.isRevoked(sessionId)).toBe(true);
    await expect(runWithToken(store, session.token)).rejects.toMatchObject({ code: "AUTH_REVOKED" });
  });

  it("同一 sessionId 换绑他人 user_id → 401 AUTH_REVOKED（T-13）", async () => {
    const { store, svc } = setup();
    const session = await svc.createSession({ userId: USER_1 });
    const { sessionId } = verifyTicket(session.token, TEST_JWT_SECRET);
    const hijacked = issueTicket(
      { tenantId: TENANT_A, userId: USER_2, roles: [RoleCode.FACTORY_ADMIN], sessionId },
      TEST_JWT_SECRET,
    );
    await expect(runWithToken(store, hijacked)).rejects.toMatchObject({ code: "AUTH_REVOKED" });
  });

  it("me 返回展开后的权限码；角色→权限默认拒绝且各角色边界正确", () => {
    const { svc } = setup();
    const me = runWithContext(ctxFor("sess-me"), () => svc.me());
    expect(me.perms).toEqual(expandPerms([RoleCode.FACTORY_ADMIN]));
    expect(expandPerms([RoleCode.OPERATOR])).not.toContain(PermCode.BILLING_WRITE);
    expect(expandPerms([RoleCode.SUPPLIER])).not.toContain(PermCode.BILLING_READ);
    expect(ROLE_PERMS["ghost_role"]).toBeUndefined();
    expect(expandPerms([RoleCode.INDIVIDUAL])).toEqual([]);
  });
});
