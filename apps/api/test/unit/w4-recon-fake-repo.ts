// apps/api/test/unit/w4-recon-fake-repo.ts —— W4 接口层单测夹具：内存 FakeReconRepo / FakeSecurity / 上下文辅助
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { AppError, ROLE_PERMS, RoleCode } from "@wl/shared";
import type { SecurityEventInput, SecurityEventService } from "../../src/common/security-event.js";
import { runWithContext, type RequestContext } from "../../src/common/tenant-context.js";
import type { RuleStatAggregate } from "../../src/modules/recon/recon-summary.js";
import type {
  CreateRunInput,
  DiffFilterInput,
  ListDiffsInput,
  ReconDiffRecord,
  ReconRepository,
  ReconRunRecord,
  UpsertRuleInput,
} from "../../src/modules/recon/recon.repository.js";
import type { ReconAttendance, ReconTimesheetItem } from "../../src/modules/recon/recon-types.js";
import { ReconService } from "../../src/modules/recon/recon.service.js";
import type { StoredRuleRow } from "../../src/modules/recon/rules/rule-registry.js";

export const TENANT_ID = "11111111-1111-4111-8111-111111111111";
export const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const SUPPLIER_ID = "33333333-3333-4333-8333-333333333333";
export const OTHER_SUPPLIER_ID = "44444444-4444-4444-8444-444444444444";
export const CTX: RequestContext = {
  tenantId: TENANT_ID,
  userId: USER_ID,
  roleCodes: [...(ROLE_PERMS[RoleCode.FACTORY_ADMIN] ?? [])],
  requestId: "req-1",
  sessionId: "sess-1",
};

export function run<T>(fn: () => Promise<T>): Promise<T> {
  return runWithContext(CTX, fn);
}

export async function caught(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    return e as AppError;
  }
  throw new Error("expected AppError");
}

export class FakeSecurity {
  events: SecurityEventInput[] = [];

  record(input: SecurityEventInput): Promise<void> {
    this.events.push(input);
    return Promise.resolve();
  }
}

/** 内存仓库：按 ReconRepository 相同方法签名记录调用并模拟落库（不碰 DB）。 */
export class FakeReconRepo {
  supplierOk = true;
  supplierNameValue = "测试供应商";
  tenantNameValue = "测试工厂";
  items: ReconTimesheetItem[] = [];
  attendances: ReconAttendance[] = [];
  prevRates: Record<string, number> = {};
  prevPeriodsQueried: string[] = [];
  ruleRows: StoredRuleRow[] = [];
  workerNames: Record<string, { name: string; idLast4: string }> = {};
  runs: ReconRunRecord[] = [];
  diffs: Array<{ runId: string; record: ReconDiffRecord }> = [];
  createdInputs: CreateRunInput[] = [];
  upserted: UpsertRuleInput[] = [];
  forceConflict = false;

  supplierExists(): Promise<boolean> {
    return Promise.resolve(this.supplierOk);
  }

  supplierName(): Promise<string | null> {
    return Promise.resolve(this.supplierNameValue);
  }

  tenantName(): Promise<string | null> {
    return Promise.resolve(this.tenantNameValue);
  }

  listTimesheetItems(_supplierId: string, period: string): Promise<ReconTimesheetItem[]> {
    return Promise.resolve(this.items.filter((i) => i.period === period));
  }

  listAttendances(): Promise<ReconAttendance[]> {
    return Promise.resolve(this.attendances);
  }

  listPreviousRates(_supplierId: string, period: string): Promise<Record<string, number>> {
    this.prevPeriodsQueried.push(period);
    return Promise.resolve(this.prevRates);
  }

  listRuleRows(): Promise<StoredRuleRow[]> {
    return Promise.resolve(this.ruleRows);
  }

  upsertRule(input: UpsertRuleInput): Promise<void> {
    this.upserted.push(input);
    const row: StoredRuleRow = { code: input.code, enabled: input.enabled, config: input.config };
    const idx = this.ruleRows.findIndex((r) => r.code === input.code);
    if (idx === -1) this.ruleRows.push(row);
    else this.ruleRows[idx] = row;
    return Promise.resolve();
  }

  createRunWithDiffs(input: CreateRunInput): Promise<ReconRunRecord | null> {
    this.createdInputs.push(input);
    if (this.forceConflict) return Promise.resolve(null);
    for (const run of this.runs) {
      if (run.supplierId === input.supplierId && run.period === input.period && run.status === "SUCCEEDED") {
        run.status = "SUPERSEDED";
      }
    }
    const run: ReconRunRecord = {
      id: randomUUID(),
      supplierId: input.supplierId,
      period: input.period,
      status: "SUCCEEDED",
      timesheetCount: input.timesheetCount,
      attendanceCount: input.attendanceCount,
      diffCount: input.diffs.length,
      declaredTotalCents: input.declaredTotalCents,
      attendanceBaseTotalCents: input.attendanceBaseTotalCents,
      deltaNetCents: input.deltaNetCents,
      createdBy: input.createdBy,
      createdAt: "2026-03-31T00:00:00.000Z",
      finishedAt: "2026-03-31T00:00:01.000Z",
    };
    this.runs.push(run);
    for (const draft of input.diffs) {
      const names = this.workerNames[draft.workerId] ?? { name: `${draft.workerId}*`, idLast4: "0000" };
      this.diffs.push({
        runId: run.id,
        record: {
          id: randomUUID(),
          runId: run.id,
          ruleCode: draft.ruleCode,
          supplierName: this.supplierNameValue,
          period: input.period,
          workerId: draft.workerId,
          workerMasked: names.name,
          idLast4: names.idLast4,
          workDate: draft.workDate,
          amountDeltaCents: draft.amountDeltaCents,
          status: "OPEN",
          respondedAt: null,
          respondRemark: null,
          detail: draft.detail,
        },
      });
    }
    return Promise.resolve(run);
  }

  findRunById(runId: string): Promise<ReconRunRecord | null> {
    return Promise.resolve(this.runs.find((r) => r.id === runId) ?? null);
  }

  findLatestSucceededRun(supplierId: string, period: string): Promise<ReconRunRecord | null> {
    const hits = this.runs.filter((r) => r.supplierId === supplierId && r.period === period && r.status === "SUCCEEDED");
    return Promise.resolve(hits[hits.length - 1] ?? null);
  }

  ruleStatsForRun(runId: string): Promise<RuleStatAggregate[]> {
    const agg = new Map<string, { count: number; deltaCents: number }>();
    for (const entry of this.diffs) {
      if (entry.runId !== runId) continue;
      const current = agg.get(entry.record.ruleCode) ?? { count: 0, deltaCents: 0 };
      current.count += 1;
      current.deltaCents += entry.record.amountDeltaCents;
      agg.set(entry.record.ruleCode, current);
    }
    return Promise.resolve(
      [...agg.entries()].map(([ruleCode, v]) => ({ ruleCode, count: v.count, deltaCents: v.deltaCents })),
    );
  }

  listHistoryResponses(supplierId: string, period: string, excludeRunId: string) {
    const keys = this.diffs
      .filter((e) => {
        const run = this.runs.find((r) => r.id === e.runId);
        return (
          run?.supplierId === supplierId &&
          e.record.period === period &&
          e.runId !== excludeRunId &&
          (e.record.status === "ACCEPTED" || e.record.status === "DISPUTED")
        );
      })
      .map((e) => ({
        workerId: e.record.workerId,
        workDate: e.record.workDate,
        ruleCode: e.record.ruleCode,
        status: e.record.status,
        respondedAt: e.record.respondedAt,
        respondRemark: e.record.respondRemark,
      }));
    return Promise.resolve(keys);
  }

  countDiffs(input: DiffFilterInput): Promise<number> {
    return Promise.resolve(this.matchedDiffs(input).length);
  }

  listAllDiffs(input: DiffFilterInput): Promise<ReconDiffRecord[]> {
    return Promise.resolve(this.matchedDiffs(input));
  }

  listDiffs(input: ListDiffsInput): Promise<{ total: number; items: ReconDiffRecord[] }> {
    const matched = this.matchedDiffs(input);
    const start = (input.page - 1) * input.pageSize;
    return Promise.resolve({ total: matched.length, items: matched.slice(start, start + input.pageSize) });
  }

  private matchedDiffs(input: DiffFilterInput): ReconDiffRecord[] {
    return this.diffs
      .filter(
        (e) =>
          e.runId === input.runId &&
          (input.status === undefined || e.record.status === input.status) &&
          (input.ruleCode === undefined || e.record.ruleCode === input.ruleCode),
      )
      .map((e) => e.record);
  }
}

export function makeReconService(): { service: ReconService; repo: FakeReconRepo; security: FakeSecurity } {
  const repo = new FakeReconRepo();
  const security = new FakeSecurity();
  return {
    service: new ReconService(repo as unknown as ReconRepository, security as unknown as SecurityEventService),
    repo,
    security,
  };
}
