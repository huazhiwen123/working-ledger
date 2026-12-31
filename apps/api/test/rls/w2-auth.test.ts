// apps/api/test/rls/w2-auth.test.ts —— W2 登录/ Cookie 会话 / CSRF / 401-403-404 端到端（真实 PG）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NestFactory } from "@nestjs/core";
import type { INestApplication } from "@nestjs/common";
import { RoleCode } from "@wl/shared";
import { AppModule } from "../../src/app.module.js";
import { assertRealPostgres, db, makeMember, makeTenant, makeTimesheet, setTenantStatus } from "./helpers.js";

let app: INestApplication | undefined;
let baseUrl = "";
let tenantA = "";
let tenantB = "";
let itemA = "";
let itemB = "";
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_IND = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER_B = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const USER_DISABLED = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const USER_SUSPENDED = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

async function call(
  path: string,
  opts: { method?: string; cookie?: string; csrf?: string; body?: unknown; token?: string } = {},
): Promise<{ status: number; json: Record<string, unknown>; setCookie: string[] }> {
  const headers: Record<string, string> = {};
  if (opts.cookie !== undefined) headers.cookie = opts.cookie;
  if (opts.csrf !== undefined) headers["x-csrf-token"] = opts.csrf;
  if (opts.token !== undefined) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const parsed: unknown = await res.json();
  const json = typeof parsed === "object" && parsed !== null ? { ...parsed } : {};
  return { status: res.status, json, setCookie: res.headers.getSetCookie() };
}

function pair(setCookie: string[]): { cookie: string; csrf: string } {
  const session = setCookie.find((c) => c.startsWith("wl_session=")) ?? "";
  const csrf = setCookie.find((c) => c.startsWith("wl_csrf=")) ?? "";
  return {
    cookie: `${session.split(";")[0] ?? ""}; ${csrf.split(";")[0] ?? ""}`,
    csrf: (csrf.split(";")[0] ?? "").replace("wl_csrf=", ""),
  };
}

async function login(code: string): Promise<{ cookie: string; csrf: string; data: Record<string, unknown> }> {
  const res = await call("/v1/auth/wechat", { method: "POST", body: { code } });
  expect(res.status).toBe(200);
  const data = res.json["data"] as Record<string, unknown>;
  return { ...pair(res.setCookie), data };
}

beforeAll(async () => {
  await assertRealPostgres();
  // Nest 12 把选项声明为仅含可选字段的 class，官方用法即传对象字面量；不涉及构造逻辑。
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  app = await NestFactory.create(AppModule, { logger: ["error"] });
  tenantA = await makeTenant("工厂A");
  tenantB = await makeTenant("工厂B");
  itemA = (await makeTimesheet(tenantA)).itemId;
  itemB = (await makeTimesheet(tenantB)).itemId;
  // 身份目录走真实 member 表（AUTH_DIRECTORY 默认 db，经 L4 认证函数登录）
  await makeMember(tenantA, { userId: USER_A, openid: "fake-openid-code-a", roles: [RoleCode.FACTORY_ADMIN] });
  await makeMember(tenantA, { userId: USER_IND, openid: "fake-openid-code-ind", roles: [RoleCode.INDIVIDUAL] });
  await makeMember(tenantB, { userId: USER_B, openid: "fake-openid-code-b", roles: [RoleCode.FACTORY_ADMIN] });
  await makeMember(tenantA, { userId: USER_DISABLED, openid: "fake-openid-code-disabled", status: "DISABLED" });
  const tenantSuspended = await makeTenant("停用工厂");
  await setTenantStatus(tenantSuspended, "SUSPENDED");
  await makeMember(tenantSuspended, { userId: USER_SUSPENDED, openid: "fake-openid-code-suspended" });
  await app.listen(0, "127.0.0.1");
  baseUrl = await app.getUrl();
});

afterAll(async () => {
  await app?.close();
  await db().$disconnect();
});

describe("W2 登录与会话（真实 PG）", () => {
  it("code2Session 登录下发 HttpOnly 会话 Cookie 与 CSRF Cookie，me 返回租户与权限码", async () => {
    const res = await call("/v1/auth/wechat", { method: "POST", body: { code: "code-a" } });
    expect(res.status).toBe(200);
    const session = res.setCookie.find((c) => c.startsWith("wl_session=")) ?? "";
    const csrf = res.setCookie.find((c) => c.startsWith("wl_csrf=")) ?? "";
    expect(session).toContain("HttpOnly");
    expect(session).toContain("SameSite=Lax");
    expect(csrf).toContain("SameSite=Lax");
    expect(csrf).not.toContain("HttpOnly");
    const { cookie } = pair(res.setCookie);
    const me = await call("/v1/auth/me", { cookie });
    expect(me.status).toBe(200);
    const data = me.json["data"] as Record<string, unknown>;
    expect(data["tenantId"]).toBe(tenantA);
    expect(data["perms"]).toContain("timesheet.write");
  });

  it("未登记 openId → 401 AUTH_REQUIRED；无凭证访问业务接口 → 401", async () => {
    const unknown = await call("/v1/auth/wechat", { method: "POST", body: { code: "not-registered" } });
    expect(unknown.status).toBe(401);
    expect(unknown.json["code"]).toBe("AUTH_REQUIRED");
    const anon = await call(`/v1/timesheet/${itemA}`);
    expect(anon.status).toBe(401);
  });
});

describe("W2 越权、CSRF 与登出（真实 PG）", () => {
  it("Cookie 认证读写：本租户 200；跨租户 404（0 行）；无权限角色 403（401/403 分开）", async () => {
    const admin = await login("code-a");
    const readOwn = await call(`/v1/timesheet/${itemA}`, { cookie: admin.cookie });
    expect(readOwn.status).toBe(200);
    const cross = await call(`/v1/timesheet/${itemB}`, { cookie: admin.cookie });
    expect(cross.status).toBe(404);
    expect(cross.json["code"]).toBe("RESOURCE_NOT_FOUND");
    const individual = await login("code-ind");
    const denied = await call(`/v1/timesheet/${itemA}`, { cookie: individual.cookie });
    expect(denied.status).toBe(403);
    expect(denied.json["code"]).toBe("PERM_DENIED");
  });

  it("Cookie 写请求 CSRF：缺 x-csrf-token → 403 CSRF_INVALID；带正确 token → 200", async () => {
    const admin = await login("code-a");
    const noCsrf = await call(`/v1/timesheet/${itemA}`, {
      method: "PATCH", cookie: admin.cookie, body: { hoursHalfStep: 12 },
    });
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.json["code"]).toBe("CSRF_INVALID");
    const okWrite = await call(`/v1/timesheet/${itemA}`, {
      method: "PATCH", cookie: admin.cookie, csrf: admin.csrf, body: { hoursHalfStep: 12 },
    });
    expect(okWrite.status).toBe(200);
  });

  it("登出撤销会话并清 Cookie：同一 Cookie 再访问 401 AUTH_REVOKED", async () => {
    const admin = await login("code-a");
    const out = await call("/v1/auth/logout", { method: "POST", cookie: admin.cookie, csrf: admin.csrf });
    expect(out.status).toBe(200);
    expect(out.setCookie.join(";")).toContain("Max-Age=0");
    const after = await call("/v1/auth/me", { cookie: admin.cookie });
    expect(after.status).toBe(401);
    expect(after.json["code"]).toBe("AUTH_REVOKED");
  });
});

describe("W2 身份目录接 member 表（L4 认证函数，真实 PG）", () => {
  it("停用成员与停用租户的 openId 登录一律 401 AUTH_REQUIRED（不泄漏原因）", async () => {
    for (const code of ["disabled", "suspended"]) {
      const res = await call("/v1/auth/wechat", { method: "POST", body: { code } });
      expect(res.status).toBe(401);
      expect(res.json["code"]).toBe("AUTH_REQUIRED");
    }
  });

  it("无租户上下文时 app_business 直接 SELECT member 仍为 0 行（RLS 未被绕过）", async () => {
    const rows = await db().$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM member`;
    expect(Number(rows[0]?.n)).toBe(0);
  });

  it("L4 函数只返回约定的 4 列（无 PII）；注入参数返回 0 行", async () => {
    const rows = await db().$queryRaw<Array<Record<string, unknown>>>`
      SELECT * FROM auth_lookup_member_by_openid(${"fake-openid-code-a"})`;
    expect(rows.length).toBe(1);
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(["role_codes", "tenant_id", "tenant_status", "user_id"]);
    expect(rows[0]?.["tenant_id"]).toBe(tenantA);
    expect(rows[0]?.["tenant_status"]).toBe("TRIAL");
    const injected = await db().$queryRaw<Array<Record<string, unknown>>>`
      SELECT * FROM auth_lookup_member_by_openid(${"' OR 1=1 --"})`;
    expect(injected.length).toBe(0);
  });

  it("开发登录入口默认关闭：POST /v1/auth/session 返回 404", async () => {
    const res = await call("/v1/auth/session", { method: "POST", body: { userId: USER_A } });
    expect(res.status).toBe(404);
  });
});
