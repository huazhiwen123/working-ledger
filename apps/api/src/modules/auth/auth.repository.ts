// apps/api/src/modules/auth/auth.repository.ts —— 仅本模块 import（R3）
import type { RoleCode } from "@wl/shared";

export interface IdentityRecord {
  userId: string;
  tenantId: string;
  roles: RoleCode[];
  /** 小程序 openId（W2 code2Session 登录映射用）。 */
  openId?: string;
}

export interface AuthRepository {
  findIdentity(userId: string): Promise<IdentityRecord | null>;
  findByOpenId(openId: string): Promise<IdentityRecord | null>;
}

/**
 * W1/W2 最小身份目录（内存）。
 * 真实目录（member 表 + openid 列 + 认证专用连接/security definer）需另开 schema 迁移，
 * 不在业务 RLS 之外直接读 member；届时只替换本类实现，AuthService 不变。
 */
export class InMemoryAuthRepository implements AuthRepository {
  private readonly identities = new Map<string, IdentityRecord>();
  private readonly byOpenId = new Map<string, IdentityRecord>();

  register(record: IdentityRecord): void {
    this.identities.set(record.userId, record);
    if (record.openId !== undefined) this.byOpenId.set(record.openId, record);
  }

  async findIdentity(userId: string): Promise<IdentityRecord | null> {
    await Promise.resolve();
    return this.identities.get(userId) ?? null;
  }

  async findByOpenId(openId: string): Promise<IdentityRecord | null> {
    await Promise.resolve();
    return this.byOpenId.get(openId) ?? null;
  }
}
