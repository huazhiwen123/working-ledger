// apps/api/src/modules/auth/auth.repository.ts —— 仅本模块 import（R3）
import { Inject, Logger } from "@nestjs/common";
import { RoleCode } from "@wl/shared";
import { PrismaService } from "../../common/prisma.service.js";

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

/** DI token：AuthModule 按 AUTH_DIRECTORY 绑定 db（member 表）或 memory（仅单测）实现。 */
export const AUTH_REPOSITORY = Symbol("AUTH_REPOSITORY");

/** L4 认证函数返回行（auth_lookup_member_by_openid / by_user，仅 4 列最小字段，无 PII）。 */
export interface AuthLookupRow {
  tenant_id: string;
  user_id: string;
  role_codes: string[] | null;
  tenant_status: string;
}

const LOGINABLE_TENANT_STATUS = new Set(["TRIAL", "ACTIVE"]);
const KNOWN_ROLES = new Set<string>(Object.values(RoleCode));
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 行 → 身份：仅 1 行、租户 TRIAL/ACTIVE、角色白名单过滤（未知角色丢弃，默认拒绝）。
 * 0 行（未登记/停用）、多行（歧义）、租户停用一律返回 null，由 AuthService 统一 401，不外泄原因。
 */
export function toIdentity(rows: readonly AuthLookupRow[]): IdentityRecord | null {
  if (rows.length !== 1) return null;
  const row = rows[0];
  if (!row || !LOGINABLE_TENANT_STATUS.has(row.tenant_status)) return null;
  const roles = (row.role_codes ?? []).filter((r): r is RoleCode => KNOWN_ROLES.has(r));
  return { userId: row.user_id, tenantId: row.tenant_id, roles };
}

/**
 * 真实身份目录：member 表（方案 A，见 docs/W2身份目录接member表迁移方案.md）。
 * 登录时尚无租户上下文，只能经 L4 SECURITY DEFINER 最小函数读取（owner=postgres）；
 * 不走 PrismaService.withTenant()、不设会话变量，也不直接 SELECT member（FORCE RLS 下恒为 0 行）。
 */
export class PrismaAuthRepository implements AuthRepository {
  private readonly logger = new Logger(PrismaAuthRepository.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async findIdentity(userId: string): Promise<IdentityRecord | null> {
    if (!UUID_RE.test(userId)) return null;
    const rows = await this.prisma.$queryRaw<AuthLookupRow[]>`
      SELECT tenant_id, user_id, role_codes, tenant_status
      FROM auth_lookup_member_by_user(${userId}::uuid)`;
    return this.resolve(rows, "user");
  }

  async findByOpenId(openId: string): Promise<IdentityRecord | null> {
    if (openId.length === 0) return null;
    const rows = await this.prisma.$queryRaw<AuthLookupRow[]>`
      SELECT tenant_id, user_id, role_codes, tenant_status
      FROM auth_lookup_member_by_openid(${openId})`;
    const identity = this.resolve(rows, "openid");
    return identity ? { ...identity, openId } : null;
  }

  private resolve(rows: AuthLookupRow[], kind: "user" | "openid"): IdentityRecord | null {
    const identity = toIdentity(rows);
    if (!identity) {
      const reason =
        rows.length > 1 ? "IDENTITY_AMBIGUOUS" : rows.length === 1 ? "TENANT_INACTIVE" : "IDENTITY_NOT_FOUND";
      this.logger.warn(`LOGIN_REJECTED kind=${kind} reason=${reason}`);
    }
    return identity;
  }
}

/** 内存身份目录：仅本地单测使用（AUTH_DIRECTORY=memory）；不用于生产。 */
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
