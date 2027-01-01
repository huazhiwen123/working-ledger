// apps/api/test/unit/w5-respond-fixtures.ts —— 差异响应服务单测夹具（FakeRepo，不碰 DB）
import { expect } from "vitest";
import type { Prisma } from "@prisma/client";
import { ROLE_PERMS, RoleCode } from "@wl/shared";
import { runWithContext, type RequestContext } from "../../src/common/tenant-context.js";
import type { SecurityEventInput, SecurityEventService } from "../../src/common/security-event.js";
import type { DisputeService } from "../../src/modules/dispute/dispute.service.js";
import type { OpenDisputeTxInput } from "../../src/modules/dispute/dispute-records.js";
import { ReconRespondService } from "../../src/modules/recon/recon-respond.service.js";
import type { ReconRespondRepository } from "../../src/modules/recon/recon-respond.repository.js";
import type { RespondBatchUpdate, RespondDiffTarget, RespondDiffUpdate, RespondUpdated } from "../../src/modules/recon/recon-records.js";

export const TENANT_ID = "11111111-1111-4111-8111-111111111111";
export const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const SUPPLIER_ID = "33333333-3333-4333-8333-333333333333";
export const OTHER_SUPPLIER_ID = "44444444-4444-4444-8444-444444444444";
export const DIFF_1 = "55555555-5555-4555-8555-555555555551";
export const DIFF_2 = "55555555-5555-4555-8555-555555555552";
export const DIFF_3 = "55555555-5555-4555-8555-555555555553";
export const NOW = "2026-03-31T10:00:00.000Z";

export const CTX: RequestContext = {
  tenantId: TENANT_ID,
  userId: USER_ID,
  roleCodes: [...(ROLE_PERMS[RoleCode.SUPPLIER] ?? [])],
  requestId: "req-1",
  sessionId: "sess-1",
};

export function runAs<T>(fn: () => Promise<T>): Promise<T> {
  return runWithContext(CTX, fn);
}

export async function caught(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (e) {
    expect(e).toHaveProperty("code");
    return e as { code: string; httpStatus: number; detail?: Record<string, unknown> };
  }
  throw new Error("expected AppError");
}

export function target(id: string = DIFF_1, over: Partial<RespondDiffTarget> = {}): RespondDiffTarget {
  return {
    id,
    supplierId: SUPPLIER_ID,
    runId: "66666666-6666-4666-8666-666666666666",
    period: "2026-03",
    workerId: "W1",
    workDate: "2026-03-02",
    ruleCode: "R-01",
    status: "OPEN",
    runStatus: "SUCCEEDED",
    ...over,
  };
}

class FakeSecurity {
  events: SecurityEventInput[] = [];
  record(input: SecurityEventInput): Promise<void> {
    this.events.push(input);
    return Promise.resolve();
  }
}

export class FakeRespondRepo {
  targets: RespondDiffTarget[] = [];
  updates: RespondDiffUpdate[] = [];
  batchUpdates: RespondBatchUpdate[] = [];
  forceBatchConflict = false;

  findDiffTargets(ids: readonly string[]): Promise<RespondDiffTarget[]> {
    return Promise.resolve(this.targets.filter((t) => ids.includes(t.id)).map((t) => ({ ...t })));
  }

  async respondDiff(
    input: RespondDiffUpdate,
    onDisputed?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<RespondUpdated | null> {
    this.updates.push(input);
    const t = this.targets.find((x) => x.id === input.diffId);
    if (t === undefined || t.supplierId !== input.supplierId || t.status !== "OPEN") return null;
    const prev = t.status;
    t.status = input.status;
    try {
      // 模拟同事务回调：失败则回滚状态更新
      if (input.status === "DISPUTED" && onDisputed !== undefined) await onDisputed({} as Prisma.TransactionClient);
    } catch (e) {
      t.status = prev;
      throw e;
    }
    return { status: input.status, respondedAt: NOW, respondRemark: input.remark };
  }

  respondBatch(input: RespondBatchUpdate): Promise<number | null> {
    this.batchUpdates.push(input);
    if (this.forceBatchConflict) return Promise.resolve(null);
    const hits = this.targets.filter(
      (t) => input.diffIds.includes(t.id) && t.supplierId === input.supplierId && t.status === "OPEN",
    );
    if (hits.length !== input.diffIds.length) return Promise.resolve(null);
    for (const t of hits) t.status = "ACCEPTED";
    return Promise.resolve(hits.length);
  }
}

export class FakeDisputeService {
  opens: OpenDisputeTxInput[] = [];
  failNext = false;

  openForDiffInTx(_tx: Prisma.TransactionClient, input: OpenDisputeTxInput): Promise<unknown> {
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error("DISPUTE_OPEN_FAILED"));
    }
    this.opens.push(input);
    return Promise.resolve({ id: "dispute-1", ...input });
  }
}

export function makeRespondService(): {
  service: ReconRespondService;
  repo: FakeRespondRepo;
  security: FakeSecurity;
  disputes: FakeDisputeService;
} {
  const repo = new FakeRespondRepo();
  const security = new FakeSecurity();
  const disputes = new FakeDisputeService();
  return {
    service: new ReconRespondService(
      repo as unknown as ReconRespondRepository,
      security as unknown as SecurityEventService,
      disputes as unknown as DisputeService,
    ),
    repo,
    security,
    disputes,
  };
}
