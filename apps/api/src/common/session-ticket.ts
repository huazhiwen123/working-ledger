// apps/api/src/common/session-ticket.ts —— W1 自包含签名票据（W2 接 code2Session / Cookie + CSRF）
import { createHmac, timingSafeEqual } from "node:crypto";
import { AppError, type RoleCode } from "@wl/shared";

export interface TicketPayload {
  tenantId: string;
  userId: string;
  roles: RoleCode[];
  sessionId: string;
  iat: number;
  exp: number;
}

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64url");
const unb64 = (s: string): string => Buffer.from(s, "base64url").toString("utf8");

function sign(data: string, secret: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

export function issueTicket(
  p: Omit<TicketPayload, "iat" | "exp">,
  secret: string,
  ttlSeconds = 8 * 3600,
): string {
  const now = Math.floor(Date.now() / 1000);
  const body = b64(JSON.stringify({ ...p, iat: now, exp: now + ttlSeconds }));
  return `${body}.${sign(body, secret)}`;
}

function parseTicketBody(body: string): TicketPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(unb64(body));
  } catch {
    throw new AppError("AUTH_REQUIRED", 401);
  }
  if (typeof parsed !== "object" || parsed === null) throw new AppError("AUTH_REQUIRED", 401);
  const v = parsed as Partial<TicketPayload>;
  if (
    typeof v.tenantId !== "string" || typeof v.userId !== "string" ||
    typeof v.sessionId !== "string" || typeof v.exp !== "number" ||
    !Array.isArray(v.roles)
  ) {
    throw new AppError("AUTH_REQUIRED", 401);
  }
  return {
    tenantId: v.tenantId,
    userId: v.userId,
    sessionId: v.sessionId,
    roles: v.roles,
    iat: typeof v.iat === "number" ? v.iat : 0,
    exp: v.exp,
  };
}

export function verifyTicket(token: string, secret: string): TicketPayload {
  const parts = token.split(".");
  if (parts.length !== 2) throw new AppError("AUTH_REQUIRED", 401);
  const body = parts[0];
  const sig = parts[1];
  if (!body || !sig) throw new AppError("AUTH_REQUIRED", 401);
  const expect = Buffer.from(sign(body, secret), "utf8");
  const actual = Buffer.from(sig, "utf8");
  if (expect.length !== actual.length || !timingSafeEqual(expect, actual)) {
    throw new AppError("AUTH_REQUIRED", 401); // T-02：篡改 tenant_id 即验签失败
  }
  const payload = parseTicketBody(body);
  if (payload.exp <= Math.floor(Date.now() / 1000)) throw new AppError("AUTH_EXPIRED", 401);
  return payload;
}

/** T-13：小程序会话换绑他人 user_id 必须拒绝。 */
export function assertSessionBinding(sessionId: string, userId: string, boundUserId: string): void {
  if (sessionId.length === 0 || userId !== boundUserId) {
    throw new AppError("AUTH_REVOKED", 401);
  }
}
