// apps/api/test/unit/w5-binding-fixtures.ts —— W5 绑定服务测试夹具（FakeRepo，不碰 DB）
import { expect } from "vitest";
import { AppError } from "@wl/shared";
import type { SecurityEventService } from "../../src/common/security-event.js";
import { runWithContext, type RequestContext } from "../../src/common/tenant-context.js";
import { BindingService } from "../../src/modules/tenant/binding.service.js";
import type { BindingRepository, MemberRow } from "../../src/modules/tenant/binding.repository.js";
import type { SupplierBinding } from "../../src/modules/tenant/dto/binding.dto.js";

export const TENANT_ID = "22222222-2222-4222-8222-222222222222";
export const SUPPLIER_ID = "33333333-3333-4333-8333-333333333333";
export const OTHER_SUPPLIER_ID = "33333333-3333-4333-8333-333333333344";
export const USER_ID = "44444444-4444-4444-8444-444444444444";

interface MemberSlot {
  phone: string;
  row: MemberRow;
}

export class FakeBindingRepo implements BindingRepository {
  supplierOk = true;
  members: MemberSlot[] = [];
  createdPhones: string[] = [];
  bindings: Array<{ userId: string; supplierId: string }> = [];
  names: Record<string, string> = { [SUPPLIER_ID]: "绑定供应商", [OTHER_SUPPLIER_ID]: "另一供应商" };

  supplierExists(): Promise<boolean> {
    return Promise.resolve(this.supplierOk);
  }

  findMemberByPhone(_tenantId: string, phoneMasked: string): Promise<MemberRow | null> {
    const slot = this.members.find((m) => m.phone === phoneMasked);
    return Promise.resolve(slot ? { ...slot.row } : null);
  }

  createMember(input: { tenantId: string; phoneMasked: string }): Promise<string> {
    this.createdPhones.push(input.phoneMasked);
    const userId = `55555555-5555-4555-8555-${String(this.createdPhones.length).padStart(12, "0")}`;
    this.members.push({ phone: input.phoneMasked, row: { userId, roleCodes: ["supplier"], supplierId: null } });
    return Promise.resolve(userId);
  }

  bindMember(_tenantId: string, userId: string, supplierId: string): Promise<void> {
    const existing = this.bindings.find((b) => b.userId === userId);
    if (existing) existing.supplierId = supplierId;
    else this.bindings.push({ userId, supplierId });
    const slot = this.members.find((m) => m.row.userId === userId);
    if (slot) slot.row.supplierId = supplierId;
    return Promise.resolve();
  }

  unbind(_tenantId: string, userId: string, supplierId: string): Promise<boolean> {
    const idx = this.bindings.findIndex((b) => b.userId === userId && b.supplierId === supplierId);
    if (idx !== -1) this.bindings.splice(idx, 1);
    return Promise.resolve(idx !== -1);
  }

  boundSupplierOf(_tenantId: string, userId: string): Promise<SupplierBinding | null> {
    const b = this.bindings.find((e) => e.userId === userId);
    return Promise.resolve(b ? { supplierId: b.supplierId, supplierName: this.names[b.supplierId] ?? "" } : null);
  }

  memberByPhone(phone: string): MemberRow | undefined {
    return this.members.find((m) => m.phone === phone)?.row;
  }
}

class FakeSecurity {
  // 私有字段使其与真实类结构不兼容，强制经断言注入（与 w4 FakeSecurity 同款口径）
  private readonly tag = "fake-security";
  events: Array<{ action: string; resourceId: string }> = [];
  record(input: { action: string; resourceId: string }): Promise<void> {
    this.events.push({ action: input.action, resourceId: input.resourceId });
    return Promise.resolve();
  }
}

export function ctxFor(perms: string[], userId = USER_ID): RequestContext {
  return { tenantId: TENANT_ID, userId, roleCodes: perms, requestId: "req-w5", sessionId: "sess-w5" };
}

export function runAs(perms: string[], fn: () => Promise<unknown>): Promise<unknown> {
  return runWithContext(ctxFor(perms), fn);
}

export const SUPPLIER_PERMS = ["recon.respond"];
export const FACTORY_PERMS = ["admin.read"];

export function makeBindingService(): { service: BindingService; repo: FakeBindingRepo; security: FakeSecurity } {
  const repo = new FakeBindingRepo();
  const security = new FakeSecurity();
  return {
    service: new BindingService(repo, security as unknown as SecurityEventService),
    repo,
    security,
  };
}

export async function caught(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    return e as AppError;
  }
  throw new Error("expected AppError but resolved");
}
