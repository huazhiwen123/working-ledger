// apps/api/test/unit/auth-chain.test.ts —— 应用层认证链路（T-01/T-02/T-12/T-13）
import { beforeAll, describe, expect, it } from "vitest";
import { AppError, RoleCode } from "@wl/shared";
import { AuthMiddleware, InMemorySessionStore } from "../../src/common/auth.middleware.js";
import { issueTicket, assertSessionBinding } from "../../src/common/session-ticket.js";
import { currentContext, type RequestContext } from "../../src/common/tenant-context.js";
import { AuthService, SESSION_TTL_SECONDS } from "../../src/modules/auth/auth.service.js";
import { InMemoryAuthRepository } from "../../src/modules/auth/auth.repository.js";
import { CreateSessionDto } from "../../src/modules/auth/dto/session.dto.js";
import { installTestEnv, TEST_JWT_SECRET } from "./test-env.js";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const USER_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function ticket(tenantId: string, sessionId = "sess-1", userId = USER_1): string {
  return issueTicket(
    { tenantId, userId, roles: [RoleCode.FACTORY_ADMIN], sessionId },
    TEST_JWT_SECRET,
    SESSION_TTL_SECONDS,
  );
}

async function runMiddleware(token: string | undefined, store = new InMemorySessionStore()): Promise<RequestContext> {
  let seen: RequestContext | undefined;
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  await new AuthMiddleware(store).use({ headers }, undefined, () => {
    seen = currentContext();
  });
  if (!seen) throw new Error("CONTEXT_NOT_SET");
  return seen;
}

describe("认证与租户上下文（应用层）", () => {
  beforeAll(installTestEnv);

  it("T-01 未登录访问任一业务接口返回 401", async () => {
    await expect(runMiddleware(undefined)).rejects.toMatchObject({ code: "AUTH_REQUIRED", httpStatus: 401 });
  });

  it("T-02 篡改票据中的 tenant_id 后验签失败返回 401", async () => {
    const raw = ticket(TENANT_A);
    const parts = raw.split(".");
    const body = parts[0];
    const sig = parts[1];
    if (!body || !sig) throw new Error("BAD_TICKET");
    const decoded: unknown = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (typeof decoded !== "object" || decoded === null) throw new Error("BAD_BODY");
    const tampered = Buffer.from(
      JSON.stringify({ ...decoded, tenantId: TENANT_B }),
      "utf8",
    ).toString("base64url");
    await expect(runMiddleware(`${tampered}.${sig}`)).rejects.toBeInstanceOf(AppError);
  });

  it("T-12 body 携带 tenant_id 时被忽略，仍按 token 归属", async () => {
    const repo = new InMemoryAuthRepository();
    repo.register({ userId: USER_1, tenantId: TENANT_A, roles: [RoleCode.FACTORY_ADMIN] });
    const svc = new AuthService(repo);
    // 模拟请求体夹带 tenant_id=B；Zod 默认剥离未知字段
    const dto = CreateSessionDto.parse({ userId: USER_1, tenant_id: TENANT_B });
    const res = await svc.createSession(dto);
    const ctx = await runMiddleware(res.token);
    expect(ctx.tenantId).toBe(TENANT_A);
  });

  it("T-13 小程序会话换绑他人 user_id 被拒绝；已撤销会话返回 401", async () => {
    expect(() => { assertSessionBinding("sess-1", USER_1, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"); })
      .toThrowError(AppError);
    const store = new InMemorySessionStore();
    await store.revoke("sess-revoked");
    await expect(runMiddleware(ticket(TENANT_A, "sess-revoked"), store)).rejects.toMatchObject({
      code: "AUTH_REVOKED",
      httpStatus: 401,
    });
  });
});
