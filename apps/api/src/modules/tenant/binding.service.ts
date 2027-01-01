// apps/api/src/modules/tenant/binding.service.ts —— 绑定编排 + supplier 会话绑定收紧（W5 D1/D2/D3）
// 会话绑定口径：supplier 角色会话（以 recon.respond 权限码为标记）一律取 member 绑定值，
// 不再接受任意 supplierId 入参（防传他人 supplierId）；未绑定 403 PERM_DENIED。
import { Inject, Injectable } from "@nestjs/common";
import { AppError, PermCode } from "@wl/shared";
import { SecurityEventService } from "../../common/security-event.js";
import { currentContext } from "../../common/tenant-context.js";
import type { BindingResult, BindSupplierDto, SupplierBinding } from "./dto/binding.dto.js";
import {
  TENANT_BINDING_REPOSITORY,
  SUPPLIER_ROLE,
  type BindingRepository,
} from "./binding.repository.js";

export const BINDING_ERRORS = {
  SUPPLIER_NOT_FOUND: "RESOURCE_NOT_FOUND",
  MEMBER_NOT_SUPPLIER: "STATE_TRANSITION_ILLEGAL",
  ALREADY_BOUND: "STATE_TRANSITION_ILLEGAL",
  NOT_BOUND: "PERM_DENIED",
} as const;

@Injectable()
export class BindingService {
  constructor(
    @Inject(TENANT_BINDING_REPOSITORY) private readonly repo: BindingRepository,
    @Inject(SecurityEventService) private readonly security: SecurityEventService,
  ) {}

  /** D2：按手机号建/找 member 并绑定供应商（工厂管理员侧操作，admin.read）。 */
  async bind(supplierId: string, dto: BindSupplierDto): Promise<BindingResult> {
    const { tenantId } = currentContext();
    if (!(await this.repo.supplierExists(supplierId, tenantId))) {
      await this.recordCrossTenantWrite(supplierId, dto.phoneMasked);
      throw new AppError(BINDING_ERRORS.SUPPLIER_NOT_FOUND, 404);
    }
    const member = await this.repo.findMemberByPhone(tenantId, dto.phoneMasked);
    if (member === null) {
      const userId = await this.repo.createMember({ tenantId, phoneMasked: dto.phoneMasked });
      await this.repo.bindMember(tenantId, userId, supplierId);
      return { supplierId, userId, memberCreated: true, rebound: false };
    }
    if (!member.roleCodes.includes(SUPPLIER_ROLE)) {
      throw new AppError(BINDING_ERRORS.MEMBER_NOT_SUPPLIER, 409, { reason: "MEMBER_NOT_SUPPLIER_ROLE" });
    }
    if (member.supplierId !== null && member.supplierId !== supplierId) {
      throw new AppError(BINDING_ERRORS.ALREADY_BOUND, 409, { reason: "SUPPLIER_ALREADY_BOUND" });
    }
    await this.repo.bindMember(tenantId, member.userId, supplierId);
    return { supplierId, userId: member.userId, memberCreated: false, rebound: member.supplierId === supplierId };
  }

  /** 解绑：member 未绑定该供应商（或不存在）一律 404，不外泄存在性。 */
  async unbind(supplierId: string, userId: string): Promise<{ unbound: true }> {
    const { tenantId } = currentContext();
    if (!(await this.repo.supplierExists(supplierId, tenantId))) {
      await this.recordCrossTenantWrite(supplierId, userId);
      throw new AppError(BINDING_ERRORS.SUPPLIER_NOT_FOUND, 404);
    }
    if (!(await this.repo.unbind(tenantId, userId, supplierId))) {
      throw new AppError("RESOURCE_NOT_FOUND", 404);
    }
    return { unbound: true };
  }

  /** GET /v1/auth/me 的 supplierBinding；无绑定（含非 supplier 角色）返回 null。 */
  async bindingOfSession(): Promise<SupplierBinding | null> {
    const { tenantId, userId } = currentContext();
    return this.repo.boundSupplierOf(tenantId, userId);
  }

  /**
   * supplier 会话绑定收紧（§4.1）：supplier 角色会话一律取绑定值（忽略入参），
   * 未绑定 403；非 supplier 角色原样透传入参（可为 undefined，由调用方决定是否必填）。
   */
  async resolveSupplierId(requested: string | undefined): Promise<string | undefined> {
    if (!this.isSupplierSession()) return requested;
    const binding = await this.bindingOfSession();
    if (binding === null) {
      throw new AppError(BINDING_ERRORS.NOT_BOUND, 403, { reason: "SUPPLIER_NOT_BOUND" });
    }
    return binding.supplierId;
  }

  /** 供应商自助接口的必填形态：supplier 取绑定值，非 supplier 未传 422。 */
  async requireSupplierId(requested: string | undefined): Promise<string> {
    const resolved = await this.resolveSupplierId(requested);
    if (resolved === undefined) {
      throw new AppError("VALIDATION_FAILED", 422, { reason: "SUPPLIER_REQUIRED", message: "缺少 supplierId" });
    }
    return resolved;
  }

  private isSupplierSession(): boolean {
    return currentContext().roleCodes.includes(PermCode.RECON_RESPOND);
  }

  private async recordCrossTenantWrite(supplierId: string, subject: string): Promise<void> {
    try {
      await this.security.record({
        action: "CROSS_TENANT_WRITE",
        resourceType: "supplier",
        resourceId: supplierId,
        payload: { supplierId, subject: subject.length > 8 ? "phone" : "userId" },
      });
    } catch {
      // 审计失败不掩盖原始 404（fail-closed 由导出路径承担；此处与 recon createRun 同策略）
    }
  }
}
