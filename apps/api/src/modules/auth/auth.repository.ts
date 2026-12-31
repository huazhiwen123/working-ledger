// apps/api/src/modules/auth/auth.repository.ts —— 仅本模块 import（R3）
import type { RoleCode } from "@wl/shared";

export interface IdentityRecord {
  userId: string;
  tenantId: string;
  roles: RoleCode[];
}

export interface AuthRepository {
  findIdentity(userId: string): Promise<IdentityRecord | null>;
}

/** W1 最小目录；W2 由 member 表 + 认证专用连接替换，不绕过业务 RLS。 */
export class InMemoryAuthRepository implements AuthRepository {
  private readonly identities = new Map<string, IdentityRecord>();

  register(record: IdentityRecord): void {
    this.identities.set(record.userId, record);
  }

  async findIdentity(userId: string): Promise<IdentityRecord | null> {
    await Promise.resolve();
    return this.identities.get(userId) ?? null;
  }
}
