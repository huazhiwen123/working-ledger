// apps/api/src/common/ownership.guard.ts —— 代码 5-5（人工逐行复核 #6）
import { AppError } from "@wl/shared";
import { currentContext } from "./tenant-context.js";

/**
 * 只做一件事：用「带租户条件的查询」验证 :id 是否属于当前租户。
 * 关键在“带租户条件”——即便 RLS 失效，这里也会返回 null。
 * 查不到统一 404，不返回 403，避免泄露资源存在性（T-03）。
 */
export async function assertOwned<T>(
  loader: (id: string, tenantId: string) => Promise<T | null>,
  id: string,
): Promise<T> {
  const { tenantId } = currentContext();
  const row = await loader(id, tenantId);
  if (!row) throw new AppError("RESOURCE_NOT_FOUND", 404);
  return row;
}
