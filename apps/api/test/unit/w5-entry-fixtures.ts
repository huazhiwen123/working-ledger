// apps/api/test/unit/w5-entry-fixtures.ts —— W5 逐日申报服务测试夹具（FakeRepo，不碰 DB）
import { PermCode } from "@wl/shared";
import { runWithContext, type RequestContext } from "../../src/common/tenant-context.js";
import { EntryService } from "../../src/modules/timesheet/entry/entry.service.js";
import type { EntryRepository, NewItemInput, NewWorkerInput } from "../../src/modules/timesheet/entry/entry.repository.js";
import type { WorkerRef } from "../../src/modules/timesheet/import/worker-resolve.js";
import { installTestEnv } from "./test-env.js";

installTestEnv();

export const TENANT_ID = "62222222-2222-4222-8222-222222222222";
export const SUPPLIER_ID = "63333333-3333-4333-8333-333333333333";
export const USER_ID = "64444444-4444-4444-8444-444444444444";

export interface FakeItem {
  id: string;
  workerId: string;
  supplierId: string;
  period: string;
  workDate: string;
  hoursHalfStep: number;
  rateCents: number;
  amountCents: number;
  createdBy: string;
  /** 人工来源口径：逐日申报必为 null（W3 导入必填批次 id） */
  sourceImportId: string | null;
}

export class FakeEntryRepo implements EntryRepository {
  supplierOk = true;
  workers: WorkerRef[] = [];
  items: FakeItem[] = [];
  createdWorkers: NewWorkerInput[] = [];
  private seq = 0;

  supplierExists(): Promise<boolean> {
    return Promise.resolve(this.supplierOk);
  }

  listWorkers(): Promise<WorkerRef[]> {
    return Promise.resolve(this.workers.map((w) => ({ ...w })));
  }

  createWorker(input: NewWorkerInput): Promise<string> {
    const existing = this.workers.find((w) => w.pii_index === input.piiIndex);
    if (existing !== undefined) return Promise.resolve(existing.id);
    this.createdWorkers.push({ ...input });
    const id = `6aaaaaaa-aaaa-4aaa-8aaa-${String(++this.seq).padStart(12, "0")}`;
    this.workers.push({ id, pii_index: input.piiIndex, name_masked: input.nameMasked, id_last4: input.idLast4 });
    return Promise.resolve(id);
  }

  findWorkerByPii(piiIndex: string): Promise<string | null> {
    return Promise.resolve(this.workers.find((w) => w.pii_index === piiIndex)?.id ?? null);
  }

  findItemByWorkerDate(_tenantId: string, workerId: string, workDate: string): Promise<{ id: string; amountCents: number } | null> {
    const item = this.items.find((i) => i.workerId === workerId && i.workDate === workDate);
    return Promise.resolve(item ? { id: item.id, amountCents: item.amountCents } : null);
  }

  createItem(input: NewItemInput): Promise<string> {
    const id = `6bbbbbbb-bbbb-4bbb-8bbb-${String(++this.seq).padStart(12, "0")}`;
    this.items.push({
      id,
      workerId: input.workerId,
      supplierId: input.supplierId,
      period: input.period,
      workDate: input.workDate,
      hoursHalfStep: input.hoursHalfStep,
      rateCents: input.rateCents,
      amountCents: input.amountCents,
      createdBy: input.createdBy,
      sourceImportId: null,
    });
    return Promise.resolve(id);
  }
}

export function ctxFor(perms: string[], userId = USER_ID): RequestContext {
  return { tenantId: TENANT_ID, userId, roleCodes: perms, requestId: "req-w5-entry", sessionId: "sess-w5-entry" };
}

export function runAs(perms: string[], fn: () => Promise<unknown>): Promise<unknown> {
  return runWithContext(ctxFor(perms), fn);
}

export const SUPPLIER_PERMS = [PermCode.RECON_RESPOND, PermCode.TIMESHEET_IMPORT];

export function makeEntryService(): { service: EntryService; repo: FakeEntryRepo } {
  const repo = new FakeEntryRepo();
  return { service: new EntryService(repo as unknown as EntryRepository), repo };
}

export async function caught(promise: Promise<unknown>): Promise<{ code: string; httpStatus: number; detail?: Record<string, unknown> }> {
  try {
    await promise;
  } catch (e) {
    return e as { code: string; httpStatus: number; detail?: Record<string, unknown> };
  }
  throw new Error("expected AppError but resolved");
}
