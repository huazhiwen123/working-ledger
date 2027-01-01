// apps/api/test/unit/w5-binding-service.test.ts —— W5 绑定编排（FakeRepo）：建档/绑定/冲突/解绑/会话绑定收紧
import { describe, expect, it } from "vitest";
import {
  FACTORY_PERMS,
  OTHER_SUPPLIER_ID,
  SUPPLIER_ID,
  SUPPLIER_PERMS,
  USER_ID,
  caught,
  makeBindingService,
  runAs,
} from "./w5-binding-fixtures.js";

const PHONE = "139****1234";

describe("W5 绑定（bind）", () => {
  it("供应商不存在 → 404 + CROSS_TENANT_WRITE，不外泄存在性", async () => {
    const { service, repo, security } = makeBindingService();
    repo.supplierOk = false;
    const err = await caught(runAs(FACTORY_PERMS, () => service.bind(SUPPLIER_ID, { phoneMasked: PHONE })));
    expect(err.code).toBe("RESOURCE_NOT_FOUND");
    expect(err.httpStatus).toBe(404);
    expect(security.events).toEqual([{ action: "CROSS_TENANT_WRITE", resourceId: SUPPLIER_ID }]);
    expect(repo.createdPhones).toEqual([]);
  });

  it("手机号未登记 → 建档（role=supplier）并绑定，memberCreated=true", async () => {
    const { service, repo } = makeBindingService();
    const result = await runAs(FACTORY_PERMS, () => service.bind(SUPPLIER_ID, { phoneMasked: PHONE }));
    expect(result).toMatchObject({ supplierId: SUPPLIER_ID, memberCreated: true, rebound: false });
    expect(repo.createdPhones).toEqual([PHONE]);
    const member = repo.memberByPhone(PHONE);
    expect(member?.roleCodes).toContain("supplier");
    expect(repo.bindings).toHaveLength(1);
  });

  it("已有 supplier 成员未绑定 → 直接绑定；重复绑定同一家 → 幂等 rebound=true", async () => {
    const { service, repo } = makeBindingService();
    repo.members.push({ phone: PHONE, row: { userId: USER_ID, roleCodes: ["supplier"], supplierId: null } });
    const first = await runAs(FACTORY_PERMS, () => service.bind(SUPPLIER_ID, { phoneMasked: PHONE }));
    expect(first).toMatchObject({ userId: USER_ID, memberCreated: false, rebound: false });
    const second = await runAs(FACTORY_PERMS, () => service.bind(SUPPLIER_ID, { phoneMasked: PHONE }));
    expect(second).toMatchObject({ userId: USER_ID, memberCreated: false, rebound: true });
    expect(repo.bindings).toEqual([{ userId: USER_ID, supplierId: SUPPLIER_ID }]);
  });

  it("已绑定其他供应商 → 409 SUPPLIER_ALREADY_BOUND；非 supplier 角色成员 → 409 MEMBER_NOT_SUPPLIER_ROLE", async () => {
    const { service, repo } = makeBindingService();
    repo.members.push({ phone: PHONE, row: { userId: USER_ID, roleCodes: ["supplier"], supplierId: OTHER_SUPPLIER_ID } });
    const bound = await caught(runAs(FACTORY_PERMS, () => service.bind(SUPPLIER_ID, { phoneMasked: PHONE })));
    expect(bound.detail).toMatchObject({ reason: "SUPPLIER_ALREADY_BOUND" });
    expect(bound.httpStatus).toBe(409);

    repo.members.push({ phone: "138****5678", row: { userId: USER_ID, roleCodes: ["factory_admin"], supplierId: null } });
    const role = await caught(runAs(FACTORY_PERMS, () => service.bind(SUPPLIER_ID, { phoneMasked: "138****5678" })));
    expect(role.detail).toMatchObject({ reason: "MEMBER_NOT_SUPPLIER_ROLE" });
    expect(role.httpStatus).toBe(409);
  });
});

describe("W5 解绑（unbind）", () => {
  it("绑定中解绑成功；再解绑（已不绑定该供应商）→ 404", async () => {
    const { service, repo } = makeBindingService();
    repo.members.push({ phone: PHONE, row: { userId: USER_ID, roleCodes: ["supplier"], supplierId: SUPPLIER_ID } });
    repo.bindings.push({ userId: USER_ID, supplierId: SUPPLIER_ID });
    await expect(runAs(FACTORY_PERMS, () => service.unbind(SUPPLIER_ID, USER_ID))).resolves.toEqual({ unbound: true });
    expect(repo.bindings).toEqual([]);
    const err = await caught(runAs(FACTORY_PERMS, () => service.unbind(SUPPLIER_ID, USER_ID)));
    expect(err.code).toBe("RESOURCE_NOT_FOUND");
    expect(err.httpStatus).toBe(404);
  });

  it("供应商不存在 → 404 + CROSS_TENANT_WRITE；绑定其他供应商的成员按 404（不外泄）", async () => {
    const { service, repo, security } = makeBindingService();
    repo.supplierOk = false;
    const missing = await caught(runAs(FACTORY_PERMS, () => service.unbind(SUPPLIER_ID, USER_ID)));
    expect(missing.code).toBe("RESOURCE_NOT_FOUND");
    expect(security.events.map((e) => e.action)).toEqual(["CROSS_TENANT_WRITE"]);

    repo.supplierOk = true;
    repo.bindings.push({ userId: USER_ID, supplierId: OTHER_SUPPLIER_ID });
    const mismatch = await caught(runAs(FACTORY_PERMS, () => service.unbind(SUPPLIER_ID, USER_ID)));
    expect(mismatch.code).toBe("RESOURCE_NOT_FOUND");
    expect(repo.bindings).toEqual([{ userId: USER_ID, supplierId: OTHER_SUPPLIER_ID }]);
  });
});

describe("W5 会话绑定收紧（resolveSupplierId）", () => {
  it("supplier 会话已绑定 → 一律取绑定值（忽略传入的他人 supplierId）", async () => {
    const { service, repo } = makeBindingService();
    repo.bindings.push({ userId: USER_ID, supplierId: SUPPLIER_ID });
    const resolved = await runAs(SUPPLIER_PERMS, () => service.resolveSupplierId(OTHER_SUPPLIER_ID));
    expect(resolved).toBe(SUPPLIER_ID);
    const omitted = await runAs(SUPPLIER_PERMS, () => service.resolveSupplierId(undefined));
    expect(omitted).toBe(SUPPLIER_ID);
  });

  it("supplier 会话未绑定 → 403 SUPPLIER_NOT_BOUND", async () => {
    const { service } = makeBindingService();
    const err = await caught(runAs(SUPPLIER_PERMS, () => service.resolveSupplierId(SUPPLIER_ID)));
    expect(err.detail).toMatchObject({ reason: "SUPPLIER_NOT_BOUND" });
    expect(err.httpStatus).toBe(403);
  });

  it("非 supplier 会话 → 透传入参；requireSupplierId 未传 → 422 SUPPLIER_REQUIRED", async () => {
    const { service } = makeBindingService();
    await expect(runAs(FACTORY_PERMS, () => service.resolveSupplierId(SUPPLIER_ID))).resolves.toBe(SUPPLIER_ID);
    const missing = await caught(runAs(FACTORY_PERMS, () => service.requireSupplierId(undefined)));
    expect(missing.detail).toMatchObject({ reason: "SUPPLIER_REQUIRED" });
    expect(missing.httpStatus).toBe(422);
    await expect(runAs(FACTORY_PERMS, () => service.requireSupplierId(SUPPLIER_ID))).resolves.toBe(SUPPLIER_ID);
  });
});
