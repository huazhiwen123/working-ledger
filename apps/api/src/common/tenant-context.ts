// apps/api/src/common/tenant-context.ts —— 代码 5-4（人工逐行复核 #3）
import { AsyncLocalStorage } from "node:async_hooks";
import { AppError } from "@wl/shared";

export interface RequestContext {
  tenantId: string;
  userId: string;
  roleCodes: string[];
  requestId: string;
  sessionId: string;
}

const als = new AsyncLocalStorage<RequestContext>();

export const runWithContext = <T>(c: RequestContext, fn: () => T): T => als.run(c, fn);

export function currentContext(): RequestContext {
  const s = als.getStore();
  if (!s) throw new AppError("TENANT_MISSING", 500); // 说明有人绕过了中间件
  return s;
}

export function tryContext(): RequestContext | undefined {
  return als.getStore();
}
