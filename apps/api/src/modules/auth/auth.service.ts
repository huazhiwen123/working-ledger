// apps/api/src/modules/auth/auth.service.ts —— 业务唯一入口
import { randomBytes, randomUUID } from "node:crypto";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { AppError, ROLE_PERMS, type RoleCode } from "@wl/shared";
import { AdapterError } from "../../adapters/_shared/errors.js";
import { WECHAT_PORT, type WechatPort } from "../../adapters/pay/pay.port.js";
import { WxPayFake } from "../../adapters/pay/wxpay.fake.js";
import { loadConfig } from "../../common/config.js";
import { InMemorySessionStore, SESSION_STORE, type SessionStore } from "../../common/session-store.js";
import { issueTicket } from "../../common/session-ticket.js";
import { currentContext } from "../../common/tenant-context.js";
import { AUTH_ERRORS } from "./errors.js";
import { AUTH_REPOSITORY, type AuthRepository, type IdentityRecord } from "./auth.repository.js";
import { BindingService } from "../tenant/binding.service.js";
import type { CreateSessionDto, SessionResponseDto, WechatLoginDto } from "./dto/session.dto.js";

export const SESSION_TTL_SECONDS = 8 * 3600;

@Injectable()
export class AuthService {
  constructor(
    @Inject(AUTH_REPOSITORY) private readonly repo: AuthRepository,
    @Optional() @Inject(SESSION_STORE) private readonly sessions: SessionStore = new InMemorySessionStore(),
    @Optional() @Inject(WECHAT_PORT) private readonly wechat: WechatPort = new WxPayFake(),
    // W5：me 的 supplierBinding 查询（TenantModule 提供；单测直构时缺省为 null）。
    @Optional() @Inject(BindingService) private readonly binding: BindingService | null = null,
  ) {}

  /**
   * 开发登录入口（按 userId 直发会话，无凭证校验）：AUTH_DEV_LOGIN 默认关闭，关闭时返回 404 隐藏接口。
   * tenantId 只由服务端身份目录映射进 token，绝不取 body/query/header（T-12）。
   */
  async createSession(dto: CreateSessionDto): Promise<SessionResponseDto> {
    if (!loadConfig(process.env).AUTH_DEV_LOGIN) throw new AppError("RESOURCE_NOT_FOUND", 404);
    const identity = await this.repo.findIdentity(dto.userId);
    if (!identity) throw new AppError(AUTH_ERRORS.NO_IDENTITY, 401);
    return this.issue(identity);
  }

  /** 小程序登录：code → code2Session → openId → 身份目录 → 会话。未登记 openId 一律 401。 */
  async loginByWechat(dto: WechatLoginDto): Promise<SessionResponseDto> {
    const openId = await this.resolveOpenId(dto.code);
    const identity = await this.repo.findByOpenId(openId);
    if (!identity) throw new AppError(AUTH_ERRORS.NO_IDENTITY, 401);
    return this.issue(identity);
  }

  async logout(): Promise<{ loggedOut: true }> {
    await this.sessions.revoke(currentContext().sessionId);
    return { loggedOut: true };
  }

  me(): { tenantId: string; userId: string; roleCodes: string[]; perms: string[]; requestId: string } {
    const c = currentContext();
    return {
      tenantId: c.tenantId,
      userId: c.userId,
      roleCodes: c.roleCodes,
      perms: c.roleCodes,
      requestId: c.requestId,
    };
  }

  /** me 扩展（W5）：附加会话供应商绑定（supplier 角色）；无绑定/非 supplier 为 null。 */
  async supplierBinding(): Promise<{ supplierId: string; supplierName: string } | null> {
    if (!this.binding) return null;
    return this.binding.bindingOfSession();
  }

  private async resolveOpenId(code: string): Promise<string> {
    try {
      const result = await this.wechat.code2Session(code);
      return result.openId;
    } catch (e) {
      if (e instanceof AdapterError) {
        throw new AppError(
          e.code === "UPSTREAM_TIMEOUT" ? "UPSTREAM_TIMEOUT" : "UPSTREAM_REJECTED",
          e.httpStatus,
        );
      }
      throw e;
    }
  }

  private async issue(identity: IdentityRecord): Promise<SessionResponseDto> {
    const sessionId = randomUUID();
    const token = issueTicket(
      {
        tenantId: identity.tenantId,
        userId: identity.userId,
        roles: identity.roles,
        sessionId,
      },
      loadConfig(process.env).JWT_SECRET,
      SESSION_TTL_SECONDS,
    );
    await this.sessions.bind(sessionId, identity.userId, SESSION_TTL_SECONDS);
    return {
      token,
      expiresInSeconds: SESSION_TTL_SECONDS,
      csrfToken: randomBytes(24).toString("base64url"),
    };
  }
}

/** 供测试/调用方确认角色→权限码展开口径（默认拒绝：未登记角色得空集）。 */
export function expandPerms(roles: readonly RoleCode[]): string[] {
  return roles.flatMap((r) => [...(ROLE_PERMS[r] ?? [])]);
}
