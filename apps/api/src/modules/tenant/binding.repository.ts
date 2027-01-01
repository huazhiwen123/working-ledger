// apps/api/src/modules/tenant/binding.repository.ts —— 仅本模块 import（R3）；全部走 withTenant（FORCE RLS）
import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../../common/prisma.service.js";
import type { SupplierBinding } from "./dto/binding.dto.js";

export const SUPPLIER_ROLE = "supplier";

export interface MemberRow {
  userId: string;
  roleCodes: string[];
  supplierId: string | null;
}

/** DI token：TenantModule 按 TENANT_BINDING_REPOSITORY 绑定 db 或 memory 实现。 */
export const TENANT_BINDING_REPOSITORY = Symbol("TENANT_BINDING_REPOSITORY");

export interface BindingRepository {
  supplierExists(supplierId: string, tenantId: string): Promise<boolean>;
  findMemberByPhone(tenantId: string, phoneMasked: string): Promise<MemberRow | null>;
  /** 未登记手机号时建档：user_id 由服务端生成（openid 留空，待 W2 首次登录映射）。 */
  createMember(input: { tenantId: string; phoneMasked: string; roles?: string[] }): Promise<string>;
  bindMember(tenantId: string, userId: string, supplierId: string): Promise<void>;
  /** 仅当该用户当前绑定的是 supplierId 时解绑；返回是否解绑成功（否则 404）。 */
  unbind(tenantId: string, userId: string, supplierId: string): Promise<boolean>;
  boundSupplierOf(tenantId: string, userId: string): Promise<SupplierBinding | null>;
}

@Injectable()
export class PrismaBindingRepository implements BindingRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async supplierExists(supplierId: string, tenantId: string): Promise<boolean> {
    const rows = await this.prisma.withTenant(async (tx) =>
      tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM supplier
        WHERE id = ${supplierId}::uuid AND tenant_id = ${tenantId}::uuid`,
    );
    return (rows[0]?.n ?? 0) > 0;
  }

  async findMemberByPhone(tenantId: string, phoneMasked: string): Promise<MemberRow | null> {
    const rows = await this.prisma.withTenant(async (tx) =>
      tx.$queryRaw<{ user_id: string; role_codes: string[] | null; supplier_id: string | null }[]>`
        SELECT user_id, role_codes, supplier_id FROM member
        WHERE tenant_id = ${tenantId}::uuid AND phone_masked = ${phoneMasked}`,
    );
    const row = rows[0];
    return row ? { userId: row.user_id, roleCodes: row.role_codes ?? [], supplierId: row.supplier_id } : null;
  }

  async createMember(input: { tenantId: string; phoneMasked: string; roles?: string[] }): Promise<string> {
    const userId = randomUUID();
    const roles = input.roles ?? [SUPPLIER_ROLE];
    await this.prisma.withTenant(async (tx) => {
      await tx.$queryRaw`
        INSERT INTO member (id, tenant_id, user_id, phone_masked, openid, role_codes, status)
        VALUES (${randomUUID()}::uuid, ${input.tenantId}::uuid, ${userId}::uuid,
                ${input.phoneMasked}, NULL, ${roles}, 'ACTIVE')`;
    });
    return userId;
  }

  async bindMember(tenantId: string, userId: string, supplierId: string): Promise<void> {
    await this.prisma.withTenant(async (tx) => {
      await tx.$queryRaw`
        UPDATE member SET supplier_id = ${supplierId}::uuid
        WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid`;
    });
  }

  async unbind(tenantId: string, userId: string, supplierId: string): Promise<boolean> {
    const rows = await this.prisma.withTenant(async (tx) =>
      tx.$queryRaw<{ user_id: string }[]>`
        UPDATE member SET supplier_id = NULL
        WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid AND supplier_id = ${supplierId}::uuid
        RETURNING user_id`,
    );
    return rows.length === 1;
  }

  async boundSupplierOf(tenantId: string, userId: string): Promise<SupplierBinding | null> {
    const rows = await this.prisma.withTenant(async (tx) =>
      tx.$queryRaw<{ supplier_id: string; name: string }[]>`
        SELECT m.supplier_id, s.name FROM member m
        JOIN supplier s ON s.tenant_id = m.tenant_id AND s.id = m.supplier_id
        WHERE m.tenant_id = ${tenantId}::uuid AND m.user_id = ${userId}::uuid AND m.supplier_id IS NOT NULL`,
    );
    const row = rows[0];
    return row ? { supplierId: row.supplier_id, supplierName: row.name } : null;
  }
}
