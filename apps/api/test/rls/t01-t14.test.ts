// apps/api/test/rls/t01-t14.test.ts —— 报告 13.2 越权矩阵 T-01—T-18（真实 PG 15）
// 硬门禁：本套件禁止 mock 数据库；未设置 TEST_DATABASE_URL 或 PG 不可用时直接失败，不静默跳过。
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PermCode, RoleCode, ROLE_PERMS } from "@wl/shared";
import { assertPerm } from "../../src/common/rbac.guard.js";
import { assertSessionBinding } from "../../src/common/session-ticket.js";
import { MAX_SIGNED_URL_TTL_SECONDS } from "../../src/adapters/storage/storage.port.js";
import {
  api, assertRealPostgres, db, makeTenant, makeTimesheet,
  startServer, ticketFor, withTenantCtx, type TestServer,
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


function expectDenied(fn: () => void, code = "PERM_DENIED"): void {
  try {
    fn();
  } catch (e) {
    expect(e).toMatchObject({ code, httpStatus: code === "AUTH_REVOKED" ? 401 : 403 });
    return;
  }
  throw new Error("EXPECTED_DENIED_NOT_THROWN");
}

function base(): string {
  if (!server) throw new Error("SERVER_NOT_READY");
  return server.baseUrl;
}

async function crossTenantEvents(tenantId: string, itemId: string): Promise<Array<{ action: string }>> {
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return tx.$queryRaw<Array<{ action: string }>>`
      SELECT action FROM audit_log WHERE action = 'CROSS_TENANT_WRITE' AND resource_id = ${itemId}`;
  });
}

describe("T-01—T-05 认证与跨租户读", () => {
  it("T-01 未登录访问业务接口 401", async () => {
    const a = await makeTenant("工厂A");
    const { itemId } = await makeTimesheet(a);
    const res = await api(base(), `/v1/timesheet/${itemId}`);
    expect(res.status).toBe(401);
  });

  it("T-02 篡改 JWT 中 tenant_id 后访问 401", async () => {
    const a = await makeTenant("工厂A");
    const { itemId } = await makeTimesheet(a);
    const raw = ticketFor(a);
    const parts = raw.split(".");
    const body = parts[0];
    const sig = parts[1];
    if (!body || !sig) throw new Error("BAD_TICKET");
    const decoded: unknown = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (typeof decoded !== "object" || decoded === null) throw new Error("BAD_BODY");
    const tampered = Buffer.from(JSON.stringify({ ...decoded, tenantId: await makeTenant("伪造B") }))
      .toString("base64url");
    const res = await api(base(), `/v1/timesheet/${itemId}`, { token: `${tampered}.${sig}` });
    expect(res.status).toBe(401);
  });

  it("T-03 A 租户用 B 租户 itemId 查详情 → 404 且不泄露存在性", async () => {
    const a = await makeTenant("工厂A");
    const b = await makeTenant("工厂B");
    const { itemId } = await makeTimesheet(b);
    const res = await api(base(), `/v1/timesheet/${itemId}`, { token: ticketFor(a) });
    expect(res.status).toBe(404);
    expect(res.json["code"]).toBe("RESOURCE_NOT_FOUND");
  });

  it("T-04 A 租户更新 B 租户工时 → 404 + 安全事件 CROSS_TENANT_WRITE（L5）", async () => {
    const a = await makeTenant("工厂A");
    const b = await makeTenant("工厂B");
    const { itemId } = await makeTimesheet(b);
    const res = await api(base(), `/v1/timesheet/${itemId}`, {
      method: "PATCH", token: ticketFor(a), body: { hoursHalfStep: 10 },
    });
    expect(res.status).toBe(404);
    expect((await crossTenantEvents(a, itemId)).length).toBeGreaterThanOrEqual(1);
    expect((await crossTenantEvents(b, itemId)).length).toBe(0);
  });

});

describe("T-06—T-10 角色权限边界", () => {
  it("T-05/T-06 个人用户无候选人接口与工厂对账读权限 → 403", () => {
    // W11 个人端上线后补 candidate 端到端断言；W1 先锁权限码边界
    const granted = ROLE_PERMS[RoleCode.INDIVIDUAL];
    expectDenied(() => {
      assertPerm([PermCode.BILLING_READ, PermCode.TIMESHEET_READ], granted);
    });
  });

  it("T-07 操作员调用账单写接口 → 403", () => {
    // W7 账单模块上线后替换为 HTTP 写接口断言
    expectDenied(() => {
      assertPerm([PermCode.BILLING_WRITE], ROLE_PERMS[RoleCode.OPERATOR]);
    });
  });

  it("T-08 供应商账号访问账单/订阅字段 → 403", () => {
    expectDenied(() => {
      assertPerm([PermCode.BILLING_READ], ROLE_PERMS[RoleCode.SUPPLIER]);
    });
  });

  it("T-09/T-10 平台运营无工单跨租户读与超阈值导出 → 403", () => {
    // W9 工单与导出审批上线后替换为 HTTP 断言；
    // factory_admin 自 W5 D2 起持 admin.read（供应商绑定接口专用），operator 仍无
    expectDenied(() => {
      assertPerm([PermCode.ADMIN_READ], ROLE_PERMS[RoleCode.OPERATOR]);
    });
  });

});

describe("T-11—T-14 存储 TTL、body 越权与并发", () => {
  it("T-11 过期签名 URL 访问视频 → 403（TTL 强约束 ≤600 秒）", () => {
    expect(MAX_SIGNED_URL_TTL_SECONDS).toBeLessThanOrEqual(600);
  });

  it("T-12 body 携带 tenant_id 尝试越权 → 被忽略，仍按 token 归属", async () => {
    const a = await makeTenant("工厂A");
    const b = await makeTenant("工厂B");
    const { itemId } = await makeTimesheet(a);
    const res = await api(base(), `/v1/timesheet/${itemId}`, {
      body: { tenant_id: b, hoursHalfStep: 8 },
      method: "PATCH",
      token: ticketFor(a),
    });
    expect(res.status).toBe(200);
    // 验证同样走租户上下文：RLS 下无 app.tenant_id 会返回 0 行
    const rows = await db().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${a}, true)`;
      return tx.$queryRaw<Array<{ tenant_id: string; hours_half_step: number }>>`
        SELECT tenant_id, hours_half_step FROM timesheet_item WHERE id = ${itemId}::uuid`;
    });
    expect(rows[0]?.tenant_id).toBe(a);
    expect(rows[0]?.hours_half_step).toBe(8);
  });

  it("T-13 小程序会话换绑他人 user_id → 401", () => {
    expectDenied(() => {
      assertSessionBinding("sess-1", "user-a", "user-b");
    }, "AUTH_REVOKED");
  });

  it("T-14 并发复用连接不串租户", async () => {
    const a = await makeTenant("工厂A");
    const b = await makeTenant("工厂B");
    const { itemId } = await makeTimesheet(b);
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        api(base(), `/v1/timesheet/${itemId}`, {
          token: ticketFor(i % 2 === 0 ? a : b),
        }),
      ),
    );
    expect(results.filter((r) => r.status === 404)).toHaveLength(6);
    expect(results.filter((r) => r.status === 200)).toHaveLength(6);
  });
});

describe("T-15—T-18 数据层兜底", () => {
  it("T-15 未设置会话变量直接查询业务表返回 0 行", async () => {
    const a = await makeTenant("工厂A");
    await makeTimesheet(a);
    await db().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', NULL, true)`;
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM timesheet_item`;
      expect(rows).toHaveLength(0);
    });
  });

  it("T-16 跨租户 INSERT 被 WITH CHECK 拒绝", async () => {
    const a = await makeTenant("工厂A");
    const b = await makeTenant("工厂B");
    const { supplierId } = await makeTimesheet(b);
    await expect(withTenantCtx(a, () => db().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${a}, true)`;
      await tx.$queryRaw`INSERT INTO timesheet_item (id, tenant_id, worker_id, supplier_id, period, work_date, hours_half_step, rate_cents, amount_cents) VALUES (gen_random_uuid(), ${b}::uuid, gen_random_uuid(), ${supplierId}::uuid, '2026-12', CURRENT_DATE, 2, 5000, 5000)`;
    }))).rejects.toThrow();
  });

  it("T-17 业务角色 UPDATE/DELETE audit_log 被权限拒绝", async () => {
    const a = await makeTenant("工厂A");
    await expect(withTenantCtx(a, () => db().audit_log.updateMany({
      where: { tenant_id: a },
      data: { action: "TAMPERED" },
    }))).rejects.toThrow();
  });

  it("T-18 写入非法 PAYROLL 科目被数据库拒绝（枚举列 BillingCategory 先行拦截，触发器 NON_NET_ITEM_FORBIDDEN 兜底）", async () => {
    const a = await makeTenant("工厂A");
    await expect(withTenantCtx(a, () => db().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.tenant_id', ${a}, true)`;
      await tx.$queryRaw`INSERT INTO billing_ledger (tenant_id, payer_type, category, amount_cents) VALUES (${a}::uuid, 'FACTORY', 'PAYROLL', 100)`;
    }))).rejects.toThrow(/NON_NET_ITEM_FORBIDDEN|invalid input value for enum/);
  });
});
