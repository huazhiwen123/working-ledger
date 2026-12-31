// apps/api/src/common/rbac.guard.ts —— 代码 5-5（人工逐行复核 #5）
import { Inject, Injectable, SetMetadata, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AppError, type PermCode } from "@wl/shared";
import { currentContext } from "./tenant-context.js";

export const PERM_KEY = "perm";
/** 用法：@Perm(PermCode.BILLING_READ) 或 @Perm(A, B) 表示全部满足 */
export const Perm = (...codes: PermCode[]) => SetMetadata(PERM_KEY, codes);

/** 纯判定函数，供守卫与单元测试共用，避免伪造 ExecutionContext。 */
export function assertPerm(need: readonly PermCode[], granted: readonly string[]): void {
  if (need.length === 0) return; // 显式开放路由（健康检查）
  if (!need.every((c) => granted.includes(c))) {
    throw new AppError("PERM_DENIED", 403);
  }
}

@Injectable()
export class RbacGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const need = this.reflector.getAllAndOverride<PermCode[]>(PERM_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    assertPerm(need, currentContext().roleCodes);
    return true;
  }
}
