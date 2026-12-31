// apps/api/src/adapters/esign/vendor.real.ts
// 端口 3 真实实现：电子签服务商（回调按 event_id 幂等，验签失败 401 且不落库）。
import { decryptAesGcm, verifyHmacSha256 } from "../_shared/crypto.js";
import { AdapterError, isRecord, parseJsonRecord } from "../_shared/errors.js";
import { parseHttpJson, requestHttp, retryWithBackoff } from "../_shared/http.js";
import type {
  ContractEvent,
  ContractEventType,
  CreateContractParams,
  CreateContractResult,
  ESignPort,
} from "./esign.port.js";

export interface ESignVendorConfig {
  readonly endpoint: string;
  readonly apiKey: string;
  readonly webhookKey: string;
  readonly aesKeyHex?: string;
  readonly timeoutMs?: number;
}

function mapEventType(raw: string): ContractEventType {
  if (raw === "SIGNED") return "SIGNED";
  if (raw === "REJECTED") return "REJECTED";
  return "EXPIRED";
}

export class ESignVendorReal implements ESignPort {
  constructor(private readonly config: ESignVendorConfig) {}

  async createContract(params: CreateContractParams): Promise<CreateContractResult> {
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: `${this.config.endpoint}/v1/contracts`,
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Api-Key": this.config.apiKey },
        body: JSON.stringify(params),
        timeoutMs: this.config.timeoutMs,
      }),
    );
    const json = parseHttpJson(result);
    const contractId = json["contract_id"];
    const signUrl = json["sign_url"];
    if (typeof contractId !== "string" || typeof signUrl !== "string") {
      throw new AdapterError("UPSTREAM_REJECTED", "ESIGN_CREATE_FAILED");
    }
    return { contractId, signUrl };
  }

  async verifyCallback(
    headers: Readonly<Record<string, string>>,
    rawBody: Buffer,
  ): Promise<ContractEvent | null> {
    await Promise.resolve();
    const signature = headers["x-sign-signature"];
    const text = rawBody.toString("utf8");
    if (typeof signature !== "string" || !verifyHmacSha256(this.config.webhookKey, text, signature)) {
      return null;
    }
    const body = parseJsonRecord(text);
    let eventBody = body;
    if (this.config.aesKeyHex !== undefined && isRecord(body["resource"])) {
      const resource = body["resource"];
      const cipher = resource["ciphertext"];
      const nonce = resource["nonce"];
      const tag = resource["tag"];
      if (typeof cipher !== "string" || typeof nonce !== "string" || typeof tag !== "string") {
        return null;
      }
      eventBody = parseJsonRecord(
        decryptAesGcm({ keyHex: this.config.aesKeyHex, nonce, ciphertext: cipher, tag }),
      );
    }
    const id = eventBody["id"];
    const contractId = eventBody["contract_id"];
    const type = eventBody["type"];
    if (typeof id !== "string" || typeof contractId !== "string" || typeof type !== "string") {
      return null;
    }
    return { id, contractId, type: mapEventType(type), raw: eventBody };
  }

  async archive(contractId: string): Promise<{ archived: boolean }> {
    const result = await retryWithBackoff(() =>
      requestHttp({
        url: `${this.config.endpoint}/v1/contracts/${encodeURIComponent(contractId)}/archive`,
        method: "POST",
        headers: { "X-Api-Key": this.config.apiKey },
        timeoutMs: this.config.timeoutMs,
      }),
    );
    parseHttpJson(result);
    return { archived: true };
  }
}
