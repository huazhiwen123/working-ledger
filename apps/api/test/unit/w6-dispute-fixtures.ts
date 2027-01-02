// apps/api/test/unit/w6-dispute-fixtures.ts —— W6 争议建单与证据上传单测夹具（Fake，不碰 DB）
import type { Prisma } from "@prisma/client";
import { sha256Hex } from "../../src/adapters/_shared/crypto.js";
import type {
  GetSignedUrlParams,
  GetSignedUrlResult,
  PutPrivateParams,
  PutPrivateResult,
  StoragePort,
} from "../../src/adapters/storage/storage.port.js";
import type { PrismaService } from "../../src/common/prisma.service.js";
import type { DisputeRuntimeConfig } from "../../src/common/config.js";
import type { SecurityEventInput, SecurityEventService } from "../../src/common/security-event.js";
import { tryContext } from "../../src/common/tenant-context.js";
import { DisputeService } from "../../src/modules/dispute/dispute.service.js";
import {
  DisputeRepository,
  type AppendEvidenceInput,
  type CloseDisputeWrite,
  type ClosedDispute,
  type ListDisputesInput,
} from "../../src/modules/dispute/dispute.repository.js";
import type {
  DisputeDiffSummary,
  DisputeListRow,
  DisputeRecord,
  EscalatedDispute,
  EvidenceRecord,
  OpenDisputeInput,
} from "../../src/modules/dispute/dispute-records.js";

export const DEFAULT_TEST_DISPUTE_CONFIG: DisputeRuntimeConfig = { slaHours: 72, sweepIntervalSeconds: 0 };

export const NOW = new Date("2027-01-01T10:00:00.000Z");
export const TENANT_ID = "11111111-1111-4111-8111-111111111111";
export const DIFF_ID = "55555555-5555-4555-8555-555555555551";
export const SUPPLIER_ID = "33333333-3333-4333-8333-333333333333";
export const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const DISPUTE_ID = "dddddddd-dddd-4ddd-8ddd-ddddddddddd1";

export function disputeRecord(over: Partial<DisputeRecord> = {}): DisputeRecord {
  return {
    id: DISPUTE_ID,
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

export function evidenceRecord(over: Partial<EvidenceRecord> = {}): EvidenceRecord {
  return {
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    tenantId: TENANT_ID,
    disputeId: DISPUTE_ID,
    uploadedBy: USER_ID,
    objectKey: `tenants/${TENANT_ID}/disputes/${DISPUTE_ID}/abc.pdf`,
    contentType: "application/pdf",
    sizeBytes: 8,
    sha256: "a".repeat(64),
    createdAt: NOW.toISOString(),
    ...over,
  };
}

export function diffSummary(over: Partial<DisputeDiffSummary> = {}): DisputeDiffSummary {
  return {
    diffId: DIFF_ID,
    ruleCode: "R-01",
    amountDeltaCents: -1000,
    workDate: "2026-03-02",
    diffStatus: "DISPUTED",
    ...over,
  };
}

export function listRow(over: Partial<DisputeListRow> = {}): DisputeListRow {
  return { record: disputeRecord(), diff: diffSummary(), evidenceCount: 0, ...over };
}

export class FakeDisputeRepo extends DisputeRepository {
  inputs: OpenDisputeInput[] = [];
  conflict = false;
  visible: DisputeRecord | null = disputeRecord();
  evidence: EvidenceRecord[] = [];
  appendFail: string | null = null;
  appendInputs: AppendEvidenceInput[] = [];
  listInputs: ListDisputesInput[] = [];
  listRows: DisputeListRow[] = [];
  listTotal: number | null = null;
  visibleDetail: DisputeListRow | null = null;
  dueTenantsList: string[] = [];
  dueTenantLimits: number[] = [];
  pendingEscalations = new Map<string, EscalatedDispute[]>();
  escalateCalls: string[] = [];
  failEscalateTenants = new Set<string>();
  closeInputs: CloseDisputeWrite[] = [];
  closeFail: string | null = null;
  closeOutcome: ClosedDispute = { diffId: DIFF_ID, closedAt: NOW, diffResolved: true };

  constructor() {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
    super({} as PrismaService);
  }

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

  findForSupplier(): Promise<DisputeRecord | null> {
    return Promise.resolve(this.visible);
  }

  listDisputes(input: ListDisputesInput): Promise<{ total: number; items: DisputeListRow[] }> {
    this.listInputs.push(input);
    return Promise.resolve({ total: this.listTotal ?? this.listRows.length, items: this.listRows });
  }

  findVisible(): Promise<DisputeListRow | null> {
    return Promise.resolve(this.visibleDetail);
  }

  listEvidence(): Promise<EvidenceRecord[]> {
    return Promise.resolve([...this.evidence]);
  }

  countEvidence(): Promise<number> {
    return Promise.resolve(this.evidence.length);
  }

  findEvidenceBySha(_tenantId: string, disputeId: string, sha256: string): Promise<EvidenceRecord | null> {
    const row = this.evidence.find((e) => e.disputeId === disputeId && e.sha256 === sha256);
    return Promise.resolve(row ?? null);
  }

  findEvidence(_tenantId: string, disputeId: string, evidenceId: string): Promise<EvidenceRecord | null> {
    const row = this.evidence.find((e) => e.disputeId === disputeId && e.id === evidenceId);
    return Promise.resolve(row ?? null);
  }

  dueTenants(limit: number): Promise<string[]> {
    this.dueTenantLimits.push(limit);
    return Promise.resolve([...this.dueTenantsList]);
  }

  escalateDueInTenant(tenantId: string): Promise<EscalatedDispute[]> {
    this.escalateCalls.push(tenantId);
    if (this.failEscalateTenants.has(tenantId)) return Promise.reject(new Error("ESCALATE_FAILED"));
    const rows = this.pendingEscalations.get(tenantId) ?? [];
    this.pendingEscalations.set(tenantId, []);
    return Promise.resolve(rows);
  }

  closeInTx(_tx: Prisma.TransactionClient, input: CloseDisputeWrite): Promise<ClosedDispute> {
    this.closeInputs.push(input);
    if (this.closeFail === "DISPUTE_STATUS_CONFLICT") {
      return Promise.reject(new Error("DISPUTE_STATUS_CONFLICT"));
    }
    if (this.closeFail !== null) return Promise.reject(new Error(this.closeFail));
    return Promise.resolve(this.closeOutcome);
  }

  appendEvidenceInTx(_tx: Prisma.TransactionClient, input: AppendEvidenceInput): Promise<EvidenceRecord> {
    this.appendInputs.push(input);
    if (this.appendFail !== null) return Promise.reject(new Error(this.appendFail));
    const row = evidenceRecord({
      objectKey: input.objectKey,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      sha256: input.sha256,
    });
    this.evidence.push(row);
    return Promise.resolve(row);
  }
}

export class FakeStorage implements StoragePort {
  readonly objects = new Map<string, Buffer>();
  readonly deleted: string[] = [];
  readonly signedRequests: GetSignedUrlParams[] = [];
  failPut = false;
  failDelete = false;
  failSign = false;

  putPrivate(params: PutPrivateParams): Promise<PutPrivateResult> {
    if (this.failPut) return Promise.reject(new Error("STORAGE_DOWN"));
    this.objects.set(params.key, params.buffer);
    return Promise.resolve({ key: params.key, sha256: sha256Hex(params.buffer) });
  }

  getSignedUrl(params: GetSignedUrlParams): Promise<GetSignedUrlResult> {
    this.signedRequests.push(params);
    if (this.failSign) return Promise.reject(new Error("STORAGE_DOWN"));
    const ttl = params.ttlSeconds ?? 600;
    const expiresAt = new Date(NOW.getTime() + ttl * 1000);
    return Promise.resolve({
      url: `https://fake.storage.local/${params.key}?exp=${String(expiresAt.getTime())}`,
      expiresAt,
    });
  }

  delete(params: { readonly key: string }): Promise<void> {
    this.deleted.push(params.key);
    if (this.failDelete) return Promise.reject(new Error("DELETE_DOWN"));
    this.objects.delete(params.key);
    return Promise.resolve();
  }
}

export class FakePrisma {
  withTenant<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return fn({} as Prisma.TransactionClient);
  }
}

export class FakeSecurity {
  events: SecurityEventInput[] = [];
  contexts: Array<{ tenantId?: string; userId?: string; requestId?: string }> = [];
  fail = false;
  record(input: SecurityEventInput): Promise<void> {
    if (this.fail) return Promise.reject(new Error("AUDIT_DOWN"));
    this.events.push(input);
    const c = tryContext();
    this.contexts.push(c ? { tenantId: c.tenantId, userId: c.userId, requestId: c.requestId } : {});
    return Promise.resolve();
  }
}

export function makeDisputeService(
  config: DisputeRuntimeConfig = DEFAULT_TEST_DISPUTE_CONFIG,
): {
  service: DisputeService;
  repo: FakeDisputeRepo;
  storage: FakeStorage;
  prisma: FakePrisma;
  security: FakeSecurity;
} {
  const repo = new FakeDisputeRepo();
  const storage = new FakeStorage();
  const prisma = new FakePrisma();
  const security = new FakeSecurity();
  return {
    service: new DisputeService(
      repo,
      prisma as unknown as PrismaService,
      storage,
      security as unknown as SecurityEventService,
      config,
    ),
    repo,
    storage,
    prisma,
    security,
  };
}
