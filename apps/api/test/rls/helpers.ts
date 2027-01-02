// apps/api/test/rls/helpers.ts —— 仅连真实 PostgreSQL，禁止 mock 数据库
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { NestFactory } from "@nestjs/core";
import { ROLE_PERMS, RoleCode } from "@wl/shared";
import { AppModule } from "../../src/app.module.js";
import { loadConfig } from "../../src/common/config.js";
import { issueTicket } from "../../src/common/session-ticket.js";
import { runWithContext, type RequestContext } from "../../src/common/tenant-context.js";

let client: PrismaClient | undefined;

export function db(): PrismaClient {
  if (!client) {
    const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!url) throw new Error("RLS_TEST_DB_REQUIRED: 请设置 TEST_DATABASE_URL");
    client = new PrismaClient({ datasources: { db: { url } } });
  }
  return client;
}

export async function assertRealPostgres(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("RLS_TEST_DB_REQUIRED: 请设置 TEST_DATABASE_URL");
  try {
    await db().$queryRaw`SELECT 1`;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(
      `RLS_TEST_DB_UNAVAILABLE: 需要真实 PostgreSQL 15（docker compose up -d 后运行 npm run db:init:test）。${msg}`,
    );
  }
}

export async function makeTenant(name: string): Promise<string> {
  const id = randomUUID();
  await db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${id}, true)`;
    // updated_at 是 Prisma @updatedAt，数据库层无默认值，raw SQL 需显式赋值
    await tx.$queryRaw`INSERT INTO tenant (id, name, plan_code, updated_at) VALUES (${id}::uuid, ${name}, 'STANDARD', now())`;
  });
  return id;
}

export async function makeTimesheet(tenantId: string): Promise<{ itemId: string; supplierId: string }> {
  const supplierId = randomUUID();
  const workerId = randomUUID();
  const itemId = randomUUID();
  await db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    await tx.$queryRaw`INSERT INTO supplier (id, tenant_id, name, credit_code) VALUES (${supplierId}::uuid, ${tenantId}::uuid, '测试供应商', ${randomUUID()})`;
    await tx.$queryRaw`INSERT INTO worker (id, tenant_id, supplier_id, pii_index, name_masked, id_last4) VALUES (${workerId}::uuid, ${tenantId}::uuid, ${supplierId}::uuid, ${randomUUID()}, '张*', '1234')`;
    await tx.$queryRaw`INSERT INTO timesheet_item (id, tenant_id, worker_id, supplier_id, period, work_date, hours_half_step, rate_cents, amount_cents) VALUES (${itemId}::uuid, ${tenantId}::uuid, ${workerId}::uuid, ${supplierId}::uuid, '2026-12', CURRENT_DATE, 16, 5000, 40000)`;
  });
  return { itemId, supplierId };
}

/** 在租户上下文内插入 member（受 RLS 约束，不绕过）；openid 供 W2 登录映射。 */
export async function makeMember(
  tenantId: string,
  input: { userId?: string; openid?: string; roles?: RoleCode[]; status?: string } = {},
): Promise<string> {
  const id = randomUUID();
  const userId = input.userId ?? randomUUID();
  const roles = (input.roles ?? [RoleCode.FACTORY_ADMIN]).join(",");
  const status = input.status ?? "ACTIVE";
  const phone = `139****${id.slice(0, 8)}`;
  await db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    await tx.$queryRaw`INSERT INTO member (id, tenant_id, user_id, phone_masked, openid, role_codes, status)
      VALUES (${id}::uuid, ${tenantId}::uuid, ${userId}::uuid, ${phone}, ${input.openid ?? null},
              string_to_array(${roles}, ','), ${status})`;
  });
  return id;
}

/** 在租户上下文内改租户状态（如 SUSPENDED），用于登录拒绝用例。 */
export async function setTenantStatus(tenantId: string, status: string): Promise<void> {
  await db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    await tx.$queryRaw`UPDATE tenant SET status = ${status}::text::"TenantStatus" WHERE id = ${tenantId}::uuid`;
  });
}

export function ticketFor(tenantId: string, roles: RoleCode[] = [RoleCode.FACTORY_ADMIN]): string {
  return issueTicket(
    { tenantId, userId: randomUUID(), roles, sessionId: randomUUID() },
    loadConfig(process.env).JWT_SECRET,
  );
}

/** W5：建带供应商绑定的 member（role=supplier）并签发其会话票据；supplier 自助接口以绑定值为准。 */
export async function boundSupplierTicket(tenantId: string, supplierId: string): Promise<string> {
  const userId = randomUUID();
  const id = randomUUID();
  await db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    await tx.$queryRaw`INSERT INTO member (id, tenant_id, user_id, phone_masked, openid, role_codes, status, supplier_id)
      VALUES (${id}::uuid, ${tenantId}::uuid, ${userId}::uuid, ${`139****${id.slice(0, 8)}`}, NULL,
              string_to_array('supplier', ','), 'ACTIVE', ${supplierId}::uuid)`;
  });
  return issueTicket(
    { tenantId, userId, roles: [RoleCode.SUPPLIER], sessionId: randomUUID() },
    loadConfig(process.env).JWT_SECRET,
  );
}

export function withTenantCtx<T>(tenantId: string, fn: () => Promise<T>, roles: RoleCode[] = [RoleCode.FACTORY_ADMIN]): Promise<T> {
  const c: RequestContext = {
    tenantId,
    userId: randomUUID(),
    roleCodes: roles.flatMap((r) => [...(ROLE_PERMS[r] ?? [])]),
    requestId: randomUUID(),
    sessionId: randomUUID(),
  };
  return runWithContext(c, fn);
}

export interface TestServer {
  baseUrl: string;
  close(): Promise<void>;
}

export async function startServer(): Promise<TestServer> {
  // W6：测试 app 默认关闭进程内 sweep 定时器（避免后台升级干扰用例）；手动 sweep 端点不受影响
  if (process.env.DISPUTE_SWEEP_INTERVAL_SECONDS === undefined) {
    process.env.DISPUTE_SWEEP_INTERVAL_SECONDS = "0";
  }
  // Nest 12 把选项声明为仅含可选字段的 class，官方用法即传对象字面量；不涉及构造逻辑。
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = await NestFactory.create(AppModule, { logger: ["error"] });
  await app.listen(0, "127.0.0.1");
  const baseUrl = await app.getUrl();
  return { baseUrl, close: () => app.close() };
}

export async function api(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const parsed: unknown = await res.json();
  const json = typeof parsed === "object" && parsed !== null ? { ...parsed } : {};
  return { status: res.status, json };
}
