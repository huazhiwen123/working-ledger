// apps/api/test/unit/w6-dispute-sweep.test.ts —— W6 步骤5 超期升级：配置 / SLA / sweep 编排 / 多租户 / 幂等 / 定时器
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { AppError, PermCode, ROLE_PERMS, RoleCode } from "@wl/shared";
import { loadDisputeConfig, type DisputeRuntimeConfig } from "../../src/common/config.js";
import { assertPerm } from "../../src/common/rbac.guard.js";
import type { SecurityEventService } from "../../src/common/security-event.js";
import {
  DISPUTE_SWEEP_ACTOR_ID,
  DISPUTE_SWEEP_REQUEST_ID,
  DISPUTE_SWEEP_TENANT_BATCH,
  DisputeSweepService,
} from "../../src/modules/dispute/dispute-sweep.service.js";
import {
  DISPUTE_ID,
  DIFF_ID,
  FakeDisputeRepo,
  FakeSecurity,
  makeDisputeService,
  TENANT_ID,
  SUPPLIER_ID,
  USER_ID,
} from "./w6-dispute-fixtures.js";
import { runAs } from "./w5-respond-fixtures.js";

const TX = {} as Prisma.TransactionClient;
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const TENANT_C = "33333333-3333-4333-8333-333333333333";
const DISPUTE_B = "dddddddd-dddd-4ddd-8ddd-ddddddddddd2";

function makeSweep(config: DisputeRuntimeConfig = { slaHours: 72, sweepIntervalSeconds: 0 }): {
  service: DisputeSweepService;
  repo: FakeDisputeRepo;
  security: FakeSecurity;
} {
  const repo = new FakeDisputeRepo();
  const security = new FakeSecurity();
  const service = new DisputeSweepService(repo, security as unknown as SecurityEventService, config);
  return { service, repo, security };
}

describe("W6 超期升级配置与 SLA", () => {
  it("默认 72h / 60s；边界 1—720 与 0=关闭可解析；非法值 CONFIG_INVALID", () => {
    expect(loadDisputeConfig({})).toEqual({ slaHours: 72, sweepIntervalSeconds: 60 });
    expect(loadDisputeConfig({ DISPUTE_SLA_HOURS: "1", DISPUTE_SWEEP_INTERVAL_SECONDS: "0" }))
      .toEqual({ slaHours: 1, sweepIntervalSeconds: 0 });
    expect(loadDisputeConfig({ DISPUTE_SLA_HOURS: "720", DISPUTE_SWEEP_INTERVAL_SECONDS: "86400" }))
      .toEqual({ slaHours: 720, sweepIntervalSeconds: 86400 });
    for (const raw of [
      { DISPUTE_SLA_HOURS: "0" },
      { DISPUTE_SLA_HOURS: "721" },
      { DISPUTE_SLA_HOURS: "1.5" },
      { DISPUTE_SLA_HOURS: "abc" },
      { DISPUTE_SWEEP_INTERVAL_SECONDS: "-1" },
      { DISPUTE_SWEEP_INTERVAL_SECONDS: "86401" },
    ]) {
      expect(() => loadDisputeConfig(raw)).toThrow("CONFIG_INVALID");
    }
  });

  it("建单 escalate_at 按配置 SLA（24h）计算，不再写死 72h", async () => {
    const { service, repo } = makeDisputeService({ slaHours: 24, sweepIntervalSeconds: 0 });
    const before = Date.now();
    await service.openForDiffInTx(TX, {
      tenantId: TENANT_ID, diffId: DIFF_ID, supplierId: SUPPLIER_ID, openedBy: USER_ID, reason: "按 24h SLA",
    });
    const escalate = repo.inputs[0]?.escalateAt.getTime() ?? 0;
    expect(escalate - before).toBeGreaterThanOrEqual(24 * 3_600_000 - 1000);
    expect(escalate - before).toBeLessThanOrEqual(24 * 3_600_000 + 1000);
  });
});

describe("W6 sweep 编排（到期 / 未到期 / 幂等 / 临时审计）", () => {
  it("到期单升级：dispute_due_tenants 批量扫描→租户升级→返回升级数", async () => {
    const { service, repo } = makeSweep();
    repo.dueTenantsList = [TENANT_ID];
    repo.pendingEscalations.set(TENANT_ID, [{ id: DISPUTE_ID, diffId: DIFF_ID }]);
    expect(await service.sweepAll()).toBe(1);
    expect(repo.dueTenantLimits).toEqual([DISPUTE_SWEEP_TENANT_BATCH]);
    expect(repo.escalateCalls).toEqual([TENANT_ID]);
  });

  it("逐单写系统审计：action/resourceType/resourceId/payload 仅 disputeId；系统 actor + SYSTEM:dispute-sweep", async () => {
    const { service, repo, security } = makeSweep();
    repo.dueTenantsList = [TENANT_ID];
    repo.pendingEscalations.set(TENANT_ID, [{ id: DISPUTE_ID, diffId: DIFF_ID }]);
    await service.sweepAll();
    expect(security.events).toEqual([{
      action: "SYSTEM:DisputeSweep.escalate",
      resourceType: "dispute",
      resourceId: DISPUTE_ID,
      payload: { disputeId: DISPUTE_ID },
    }]);
    expect(security.contexts).toEqual([{
      tenantId: TENANT_ID,
      userId: DISPUTE_SWEEP_ACTOR_ID,
      requestId: DISPUTE_SWEEP_REQUEST_ID,
    }]);
  });

  it("未到期 / 无租户：升级 0、不写审计；重复 sweep 幂等（第二次 0、审计不重复）", async () => {
    const { service, repo, security } = makeSweep();
    expect(await service.sweepAll()).toBe(0);
    expect(security.events).toHaveLength(0);

    repo.dueTenantsList = [TENANT_ID];
    repo.pendingEscalations.set(TENANT_ID, [{ id: DISPUTE_ID, diffId: DIFF_ID }]);
    expect(await service.sweepAll()).toBe(1);
    expect(await service.sweepAll()).toBe(0);
    expect(security.events).toHaveLength(1);
  });

  it("多租户循环：逐租户升级并各自写审计；单租户失败记日志不阻断其他租户", async () => {
    const { service, repo, security } = makeSweep();
    repo.dueTenantsList = [TENANT_ID, TENANT_B, TENANT_C];
    repo.pendingEscalations.set(TENANT_ID, [{ id: DISPUTE_ID, diffId: DIFF_ID }]);
    repo.pendingEscalations.set(TENANT_B, [{ id: DISPUTE_B, diffId: DIFF_ID }]);
    repo.pendingEscalations.set(TENANT_C, [{ id: "d3", diffId: DIFF_ID }]);
    repo.failEscalateTenants.add(TENANT_B);

    expect(await service.sweepAll()).toBe(2);
    expect(repo.escalateCalls).toEqual([TENANT_ID, TENANT_B, TENANT_C]);
    expect(security.events.map((e) => e.resourceId)).toEqual([DISPUTE_ID, "d3"]);
    expect(security.contexts.map((c) => c.tenantId)).toEqual([TENANT_ID, TENANT_C]);
  });

});

describe("W6 手动 sweep 入口", () => {
  it("sweepCurrentTenant 取当前上下文租户并返回 { escalated }；系统审计仍用系统 actor", async () => {
    const { service, repo, security } = makeSweep();
    repo.pendingEscalations.set(TENANT_ID, [{ id: DISPUTE_ID, diffId: DIFF_ID }]);
    const res = await runAs(() => service.sweepCurrentTenant());
    expect(res).toEqual({ escalated: 1 });
    expect(repo.escalateCalls).toEqual([TENANT_ID]);
    expect(security.contexts[0]).toMatchObject({ userId: DISPUTE_SWEEP_ACTOR_ID, requestId: DISPUTE_SWEEP_REQUEST_ID });
    expect(await runAs(() => service.sweepCurrentTenant())).toEqual({ escalated: 0 });
  });
});

describe("W6 sweep 定时器", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("间隔 0 不启动；正数按间隔触发 sweepAll；onModuleDestroy 后停止", async () => {
    vi.useFakeTimers();
    const off = makeSweep({ slaHours: 72, sweepIntervalSeconds: 0 });
    off.service.onModuleInit();
    await vi.advanceTimersByTimeAsync(5000);
    expect(off.repo.dueTenantLimits).toHaveLength(0);
    off.service.onModuleDestroy();

    const on = makeSweep({ slaHours: 72, sweepIntervalSeconds: 1 });
    on.service.onModuleInit();
    await vi.advanceTimersByTimeAsync(1000);
    expect(on.repo.dueTenantLimits).toHaveLength(1);
    on.service.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(3000);
    expect(on.repo.dueTenantLimits).toHaveLength(1);
  });
});

describe("W6 dispute.manage 权限", () => {
  it("factory_admin / operator 可 sweep；supplier / individual 403", () => {
    for (const role of [RoleCode.FACTORY_ADMIN, RoleCode.OPERATOR]) {
      expect(() => {
        assertPerm([PermCode.DISPUTE_MANAGE], ROLE_PERMS[role] ?? []);
      }).not.toThrow();
    }
    for (const role of [RoleCode.SUPPLIER, RoleCode.INDIVIDUAL]) {
      expect(() => {
        assertPerm([PermCode.DISPUTE_MANAGE], ROLE_PERMS[role] ?? []);
      }).toThrow(AppError);
    }
  });
});
