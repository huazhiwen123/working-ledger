// apps/api/test/unit/w6-dispute-fixtures.ts —— W6 争议单建单单测夹具（FakeRepo，不碰 DB）
import type { Prisma } from "@prisma/client";
import { DisputeService } from "../../src/modules/dispute/dispute.service.js";
import { DisputeRepository } from "../../src/modules/dispute/dispute.repository.js";
import type { DisputeRecord, OpenDisputeInput } from "../../src/modules/dispute/dispute-records.js";

export const NOW = new Date("2027-01-01T10:00:00.000Z");
export const TENANT_ID = "11111111-1111-4111-8111-111111111111";
export const DIFF_ID = "55555555-5555-4555-8555-555555555551";
export const SUPPLIER_ID = "33333333-3333-4333-8333-333333333333";
export const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

export function disputeRecord(over: Partial<DisputeRecord> = {}): DisputeRecord {
  return {
    id: "dddddddd-dddd-4ddd-8ddd-ddddddddddd1",
    tenantId: TENANT_ID,
    diffId: DIFF_ID,
    supplierId: SUPPLIER_ID,
    status: "OPEN",
    evidenceRefs: [],
    openedBy: USER_ID,
    reason: "当日未排班",
    escalateAt: new Date(NOW.getTime() + 72 * 3_600_000).toISOString(),
    escalatedAt: null,
    closedBy: null,
    closedAt: null,
    closeRemark: null,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...over,
  };
}

export class FakeDisputeRepo extends DisputeRepository {
  inputs: OpenDisputeInput[] = [];
  conflict = false;

  openForDiff(_tx: Prisma.TransactionClient, input: OpenDisputeInput): Promise<DisputeRecord> {
    this.inputs.push(input);
    // 模拟 ON CONFLICT DO NOTHING 后回读既有单（保持既有状态，不覆盖）
    if (this.conflict) return Promise.resolve(disputeRecord({ status: "EVIDENCE", reason: "既有理由" }));
    return Promise.resolve(disputeRecord({
      openedBy: input.openedBy,
      reason: input.reason,
      escalateAt: input.escalateAt.toISOString(),
    }));
  }
}

export function makeDisputeService(): { service: DisputeService; repo: FakeDisputeRepo } {
  const repo = new FakeDisputeRepo();
  return { service: new DisputeService(repo), repo };
}
