// apps/api/src/modules/tenant/dto/binding.dto.ts —— W5 供应商绑定契约（Zod，接口唯一事实源）
// 口径见 docs/W5供应商账号与差异响应设计方案.md §6（D2：工厂管理员侧开通绑定）。
import { z } from "zod";

/** member.phone_masked 存储形态（如 139****1234）；绑定入参即按此形态匹配/建档。 */
const PHONE_MASKED_PATTERN = /^\d{3}\*\*\*\*\d{4}$/;

/** POST /v1/admin/suppliers/:supplierId/bindings */
export const BindSupplierDto = z.object({
  phoneMasked: z.string().trim().regex(PHONE_MASKED_PATTERN, "手机号须为掩码形态 139****1234"),
  remark: z.string().trim().max(200).optional(),
});
export type BindSupplierDto = z.infer<typeof BindSupplierDto>;

export const SupplierIdParamDto = z.object({ supplierId: z.uuid() });
export type SupplierIdParamDto = z.infer<typeof SupplierIdParamDto>;

/** DELETE /v1/admin/suppliers/:supplierId/bindings/:userId */
export const UnbindParamDto = z.object({ supplierId: z.uuid(), userId: z.uuid() });
export type UnbindParamDto = z.infer<typeof UnbindParamDto>;

/** 绑定结果：memberCreated=按手机号新建 supplier 成员；rebound=true 表示重复绑定同一家（幂等）。 */
export interface BindingResult {
  supplierId: string;
  userId: string;
  memberCreated: boolean;
  rebound: boolean;
}

/** 会话供应商绑定（GET /v1/auth/me 的 supplierBinding 字段）。 */
export interface SupplierBinding {
  supplierId: string;
  supplierName: string;
}
