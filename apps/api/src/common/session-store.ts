// apps/api/src/common/session-store.ts —— W2/W6 会话存储（会话绑定、撤销、过期）
// 单例由 AuthModule 提供（Token: SESSION_STORE），AuthMiddleware 与 AuthService 共用同一实例。
// 默认 DbSessionStore（PostgreSQL app_session 表 + L6 SECURITY DEFINER 函数，重启不丢）；
// 本地单测用 InMemorySessionStore（SESSION_STORE=memory）。
import { Inject, Injectable } from "@nestjs/common";
import { AppError } from "@wl/shared";
import { PrismaService } from "./prisma.service.js";

export const SESSION_STORE = Symbol.for("wl.common.session-store");

export interface SessionStore {
  /** 登录成功时登记会话与 user_id 绑定（T-13 换绑检测用）。 */
  bind(sessionId: string, userId: string, ttlSeconds: number): Promise<void>;
  isRevoked(sessionId: string): Promise<boolean>;
  /** 已绑定的会话若被换绑他人 user_id 则 401（T-13）。 */
  assertBinding(sessionId: string, userId: string): Promise<void>;
  revoke(sessionId: string): Promise<void>;
}

interface SessionMeta {
  readonly userId: string;
  readonly expiresAt: number;
}

/** 仅本地单测使用；不跨进程、不持久化。 */
export class InMemorySessionStore implements SessionStore {
  private readonly revoked = new Set<string>();
  private readonly meta = new Map<string, SessionMeta>();

  bind(sessionId: string, userId: string, ttlSeconds: number): Promise<void> {
    this.meta.set(sessionId, { userId, expiresAt: Date.now() + ttlSeconds * 1000 });
    return Promise.resolve();
  }

  isRevoked(sessionId: string): Promise<boolean> {
    if (this.revoked.has(sessionId)) return Promise.resolve(true);
    const m = this.meta.get(sessionId);
    return Promise.resolve(m !== undefined && m.expiresAt <= Date.now());
  }

  assertBinding(sessionId: string, userId: string): Promise<void> {
    const m = this.meta.get(sessionId);
    if (m !== undefined && m.userId !== userId) {
      return Promise.reject(new AppError("AUTH_REVOKED", 401));
    }
    return Promise.resolve();
  }

  revoke(sessionId: string): Promise<void> {
    this.revoked.add(sessionId);
    return Promise.resolve();
  }
}

interface SessionStateRow {
  user_id: string;
  revoked: boolean;
  expired: boolean;
}

/**
 * L6 会话持久化：app_session 表对 app_business 无表权限（RLS deny-all + REVOKE），
 * 只能经 L6 SECURITY DEFINER 函数（06-session.sql）读写；不依赖租户上下文。
 */
@Injectable()
export class DbSessionStore implements SessionStore {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async bind(sessionId: string, userId: string, ttlSeconds: number): Promise<void> {
    // 函数返回 void，Prisma 的 $queryRaw 无法反序列化 void 列，改用 $executeRaw
    await this.prisma.$executeRaw`
      SELECT session_bind(${sessionId}::uuid, ${userId}::uuid, ${ttlSeconds}::int)`;
  }

  async isRevoked(sessionId: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<SessionStateRow[]>`
      SELECT user_id, revoked, expired FROM session_state(${sessionId}::uuid)`;
    const row = rows[0];
    return row !== undefined && (row.revoked || row.expired);
  }

  async assertBinding(sessionId: string, userId: string): Promise<void> {
    const rows = await this.prisma.$queryRaw<Array<{ user_id: string }>>`
      SELECT user_id FROM session_state(${sessionId}::uuid)`;
    const row = rows[0];
    if (row !== undefined && row.user_id !== userId) {
      throw new AppError("AUTH_REVOKED", 401);
    }
  }

  async revoke(sessionId: string): Promise<void> {
    await this.prisma.$executeRaw`SELECT session_revoke(${sessionId}::uuid)`;
  }
}
