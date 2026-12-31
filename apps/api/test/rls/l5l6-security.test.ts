// apps/api/test/rls/l5l6-security.test.ts —— L5 审计链校验 + L6 会话持久化/限流（真实 PG）
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppError } from "@wl/shared";
import { DbSessionStore } from "../../src/common/session-store.js";
import type { PrismaService } from "../../src/common/prisma.service.js";
import {
  api, assertRealPostgres, db, makeTenant, makeTimesheet, startServer, ticketFor,
  type TestServer,
} from "./helpers.js";

let server: TestServer | undefined;

beforeAll(async () => {
  await assertRealPostgres();
  server = await startServer();
});

afterAll(async () => {
  await server?.close();
  await db().$disconnect();
});

function base(): string {
  if (!server) throw new Error("SERVER_NOT_READY");
  return server.baseUrl;
}

async function auditRows(tenantId: string): Promise<Array<{ action: string; hash: string; prev_hash: string }>> {
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return tx.$queryRaw<Array<{ action: string; hash: string; prev_hash: string }>>`
      SELECT action, hash, prev_hash FROM audit_log ORDER BY created_at ASC, id ASC`;
  });
}

async function verifyChain(tenantId: string, target: string = tenantId): Promise<boolean> {
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    const rows = await tx.$queryRaw<Array<{ ok: boolean }>>`SELECT audit_chain_verify(${target}::uuid) AS ok`;
    return rows[0]?.ok === true;
  });
}

describe("L5 安全事件与审计链", () => {
  it("成功写 + 跨租户写都入链；audit_chain_verify 校验通过，跨租户调用返回 false", async () => {
    const a = await makeTenant("审计链工厂A");
    const b = await makeTenant("审计链工厂B");
    const { itemId: own } = await makeTimesheet(a);
    const { itemId: other } = await makeTimesheet(b);
    const token = ticketFor(a);
    const ok = await api(base(), `/v1/timesheet/${own}`, { method: "PATCH", token, body: { hoursHalfStep: 10 } });
    expect(ok.status).toBe(200);
    const denied = await api(base(), `/v1/timesheet/${other}`, { method: "PATCH", token, body: { hoursHalfStep: 8 } });
    expect(denied.status).toBe(404);

    const rows = await auditRows(a);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.some((r) => r.action === "CROSS_TENANT_WRITE")).toBe(true);
    // 哈希链串联：后一行 prev_hash 等于前一行 hash
    for (let i = 1; i < rows.length; i += 1) {
      expect(rows[i]?.prev_hash).toBe(rows[i - 1]?.hash);
    }
    expect(await verifyChain(a)).toBe(true);
    expect(await verifyChain(a, b)).toBe(false);
    expect(await verifyChain(a, randomUUID())).toBe(false);
  });
});

describe("L6 会话持久化与表权限", () => {
  it("app_business 直连 app_session 被拒绝（表权限已收回 + RLS deny-all）", async () => {
    await expect(db().$queryRaw`SELECT id FROM app_session`).rejects.toThrow();
  });

  it("DbSessionStore 跨实例可见（重启不丢）；撤销后不可用；过期视为撤销", async () => {
    const store1 = new DbSessionStore(db() as unknown as PrismaService);
    const store2 = new DbSessionStore(db() as unknown as PrismaService);
    const sid = randomUUID();
    const uid = randomUUID();
    await store1.bind(sid, uid, 3600);
    await expect(store2.assertBinding(sid, uid)).resolves.toBeUndefined();
    expect(await store2.isRevoked(sid)).toBe(false);
    await expect(store2.assertBinding(sid, randomUUID())).rejects.toBeInstanceOf(AppError);

    await store1.revoke(sid);
    expect(await store2.isRevoked(sid)).toBe(true);

    const expired = randomUUID();
    await store1.bind(expired, uid, 1);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(await store2.isRevoked(expired)).toBe(true);
  });
});

describe("L6 登录限流（端到端）", () => {
  it("同一 IP 超过阈值返回 429 RATE_LIMITED", async () => {
    const prev = process.env.LOGIN_RATE_LIMIT_PER_MIN;
    process.env.LOGIN_RATE_LIMIT_PER_MIN = "2";
    const limited = await startServer();
    try {
      const first = await api(limited.baseUrl, "/v1/auth/wechat", { method: "POST", body: { code: "x" } });
      const second = await api(limited.baseUrl, "/v1/auth/wechat", { method: "POST", body: { code: "x" } });
      const third = await api(limited.baseUrl, "/v1/auth/wechat", { method: "POST", body: { code: "x" } });
      expect(first.status).toBe(401);
      expect(second.status).toBe(401);
      expect(third.status).toBe(429);
      expect(third.json["code"]).toBe("RATE_LIMITED");
    } finally {
      await limited.close();
      process.env.LOGIN_RATE_LIMIT_PER_MIN = prev ?? "20";
    }
  });
});
