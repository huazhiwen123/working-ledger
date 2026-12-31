// apps/api/src/modules/auth/auth.service.ts —— 业务唯一入口
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { AppError } from "@wl/shared";
import { loadConfig } from "../../common/config.js";
import { issueTicket } from "../../common/session-ticket.js";
import { currentContext } from "../../common/tenant-context.js";
import { AUTH_ERRORS } from "./errors.js";
import { InMemoryAuthRepository } from "./auth.repository.js";
import type { CreateSessionDto, SessionResponseDto } from "./dto/session.dto.js";

export const SESSION_TTL_SECONDS = 8 * 3600;

@Injectable()
export class AuthService {
  constructor(@Inject(InMemoryAuthRepository) private readonly repo: InMemoryAuthRepository) {}

  /** tenantId 只由服务端身份目录映射进 token，绝不取 body/query/header（T-12）。 */
  async createSession(dto: CreateSessionDto): Promise<SessionResponseDto> {
    const identity = await this.repo.findIdentity(dto.userId);
    if (!identity) throw new AppError(AUTH_ERRORS.NO_IDENTITY, 401);
    const token = issueTicket(
      {
        tenantId: identity.tenantId,
        userId: identity.userId,
        roles: identity.roles,
        sessionId: randomUUID(),
      },
      loadConfig(process.env).JWT_SECRET,
      SESSION_TTL_SECONDS,
    );
    return { token, expiresInSeconds: SESSION_TTL_SECONDS };
  }

  me(): { tenantId: string; userId: string; roleCodes: string[]; requestId: string } {
    const c = currentContext();
    return { tenantId: c.tenantId, userId: c.userId, roleCodes: c.roleCodes, requestId: c.requestId };
  }
}

export { InMemoryAuthRepository };
