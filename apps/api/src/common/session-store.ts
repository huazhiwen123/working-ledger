// apps/api/src/common/session-store.ts —— W2 会话存储（会话绑定、撤销、过期）
// 单例由 AuthModule 提供（Token: SESSION_STORE），AuthMiddleware 与 AuthService 共用同一实例。
import { AppError } from "@wl/shared";

export const SESSION_STORE = Symbol.for("wl.common.session-store");

export interface SessionStore {
  /** 登录成功时登记会话与 user_id 绑定（T-13 换绑检测用）。 */
  bind(sessionId: string, userId: string, ttlSeconds: number): void;
  isRevoked(sessionId: string): boolean;
  /** 已绑定的会话若被换绑他人 user_id 则 401（T-13）。 */
  assertBinding(sessionId: string, userId: string): void;
  revoke(sessionId: string): void;
}

interface SessionMeta {
  readonly userId: string;
  readonly expiresAt: number;
}

/** W2 默认内存实现；生产切 Redis/数据库实现时只替换本类（接口不变）。 */
export class InMemorySessionStore implements SessionStore {
  private readonly revoked = new Set<string>();
  private readonly meta = new Map<string, SessionMeta>();

  bind(sessionId: string, userId: string, ttlSeconds: number): void {
    this.meta.set(sessionId, { userId, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  isRevoked(sessionId: string): boolean {
    if (this.revoked.has(sessionId)) return true;
    const m = this.meta.get(sessionId);
    return m !== undefined && m.expiresAt <= Date.now();
  }

  assertBinding(sessionId: string, userId: string): void {
    const m = this.meta.get(sessionId);
    if (m !== undefined && m.userId !== userId) {
      throw new AppError("AUTH_REVOKED", 401);
    }
  }

  revoke(sessionId: string): void {
    this.revoked.add(sessionId);
  }
}
