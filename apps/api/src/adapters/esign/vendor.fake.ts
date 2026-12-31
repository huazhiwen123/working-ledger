// apps/api/src/adapters/esign/vendor.fake.ts
// 端口 3 Fake：内存合同 + 可模拟签署/拒签/超时事件，不连外网。
import { hmacSha256Hex } from "../_shared/crypto.js";
import { isRecord } from "../_shared/errors.js";
import type {
  ContractEvent,
  CreateContractParams,
  CreateContractResult,
  ESignPort,
} from "./esign.port.js";

export interface ESignFakeConfig {
  readonly webhookKey?: string;
}

export class ESignVendorFake implements ESignPort {
  private readonly webhookKey: string;
  private readonly contracts = new Map<string, CreateContractParams>();
  readonly events: ContractEvent[] = [];
  archivedIds: string[] = [];

  constructor(config: ESignFakeConfig = {}) {
    this.webhookKey = config.webhookKey ?? "esign-fake-webhook-key";
  }

  async createContract(params: CreateContractParams): Promise<CreateContractResult> {
    await Promise.resolve();
    const contractId = `fake-contract-${String(this.contracts.size + 1)}`;
    this.contracts.set(contractId, params);
    return { contractId, signUrl: `https://fake.esign.local/sign/${contractId}` };
  }

  async verifyCallback(
    headers: Readonly<Record<string, string>>,
    rawBody: Buffer,
  ): Promise<ContractEvent | null> {
    await Promise.resolve();
    const signature = headers["x-sign-signature"];
    const text = rawBody.toString("utf8");
    if (signature !== hmacSha256Hex(this.webhookKey, text)) return null;
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return null;
    const record = parsed;
    const id = record["id"];
    const contractId = record["contract_id"];
    const type = record["type"];
    if (typeof id !== "string" || typeof contractId !== "string" || typeof type !== "string") {
      return null;
    }
    const event: ContractEvent = {
      id,
      contractId,
      type: type === "SIGNED" || type === "REJECTED" ? type : "EXPIRED",
      raw: record,
    };
    this.events.push(event);
    return event;
  }

  async archive(contractId: string): Promise<{ archived: boolean }> {
    await Promise.resolve();
    if (!this.contracts.has(contractId)) return { archived: false };
    this.archivedIds.push(contractId);
    return { archived: true };
  }

  /** 生成可重放的测试回调；同一 event 连续投递由上层按 event_id 幂等去重。 */
  pushEvent(event: ContractEvent): { readonly headers: Record<string, string>; readonly rawBody: Buffer } {
    const rawBody = Buffer.from(JSON.stringify(event), "utf8");
    return {
      headers: { "x-sign-signature": hmacSha256Hex(this.webhookKey, rawBody.toString("utf8")) },
      rawBody,
    };
  }
}
