// apps/api/src/modules/dispute/dispute-sweep.service.ts —— W6 超期升级：进程内定时 sweep + 本租户手动 sweep
// 多副本安全：条件更新幂等（仅 OPEN/EVIDENCE 且 escalate_at<=now() 能翻为 ESCALATED），无需分布式锁。
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { DISPUTE_CONFIG, type DisputeRuntimeConfig } from "../../common/config.js";
import { SecurityEventService, SYSTEM_ACTIONS } from "../../common/security-event.js";
import { currentContext, runWithContext, type RequestContext } from "../../common/tenant-context.js";
import { DisputeRepository } from "./dispute.repository.js";

/** 系统 actor 常量（W6 D4）：无对应 member 行，仅用于系统任务审计（audit_log.actor_id NOT NULL UUID）。 */
export const DISPUTE_SWEEP_ACTOR_ID = "00000000-0000-4000-8000-000000000000";
/** 系统任务 request_id：区分定时/手动 sweep 产生的系统审计与 HTTP 请求审计。 */
export const DISPUTE_SWEEP_REQUEST_ID = "SYSTEM:dispute-sweep";
/** 单轮跨租户扫描租户数上限（dispute_due_tenants(p_limit)）。 */
export const DISPUTE_SWEEP_TENANT_BATCH = 50;

@Injectable()
export class DisputeSweepService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DisputeSweepService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;

  constructor(
    @Inject(DisputeRepository) private readonly repo: DisputeRepository,
    @Inject(SecurityEventService) private readonly security: SecurityEventService,
    @Inject(DISPUTE_CONFIG) private readonly config: DisputeRuntimeConfig,
  ) {}

  onModuleInit(): void {
    if (this.config.sweepIntervalSeconds <= 0) return;
    this.timer = setInterval(() => {
      void this.sweepAll().catch((err: unknown) => {
        this.logger.error(`DISPUTE_SWEEP_FAILED: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, this.config.sweepIntervalSeconds * 1000);
  }

  onModuleDestroy(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  /** 全量扫描：dispute_due_tenants(50) → 逐租户升级；单租户失败只记日志，不影响其他租户。 */
  async sweepAll(): Promise<number> {
    if (this.sweeping) return 0;
    this.sweeping = true;
    try {
      const tenants = await this.repo.dueTenants(DISPUTE_SWEEP_TENANT_BATCH);
      let escalated = 0;
      for (const tenantId of tenants) {
        try {
          escalated += await this.sweepTenant(tenantId);
        } catch (err) {
          this.logger.error(`DISPUTE_SWEEP_TENANT_FAILED tenant=${tenantId}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return escalated;
    } finally {
      this.sweeping = false;
    }
  }

  /** 手动端点（当前租户，dispute.manage）：运维/测试/冒烟用；幂等。 */
  async sweepCurrentTenant(): Promise<{ escalated: number }> {
    const { tenantId } = currentContext();
    return { escalated: await this.sweepTenant(tenantId) };
  }

  /** 单租户条件升级 + 逐单系统审计（系统 actor / request_id=SYSTEM:dispute-sweep / payload 仅 disputeId）。 */
  async sweepTenant(tenantId: string): Promise<number> {
    const rows = await this.runAsSystem(tenantId, () => this.repo.escalateDueInTenant(tenantId));
    for (const row of rows) {
      await this.runAsSystem(tenantId, () => this.security.record({
        action: SYSTEM_ACTIONS.DISPUTE_ESCALATE,
        resourceType: "dispute",
        resourceId: row.id,
        payload: { disputeId: row.id },
      }));
    }
    return rows.length;
  }

  private runAsSystem<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
    const ctx: RequestContext = {
      tenantId,
      userId: DISPUTE_SWEEP_ACTOR_ID,
      roleCodes: [],
      requestId: DISPUTE_SWEEP_REQUEST_ID,
      sessionId: DISPUTE_SWEEP_REQUEST_ID,
    };
    return runWithContext(ctx, fn);
  }
}
