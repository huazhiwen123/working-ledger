// apps/api/src/adapters/esign/esign.port.ts
// 端口 3/7：电子签（合规能力外包，回调按 event_id 幂等）。
// 依赖纪律 R4：本文件不得 import 任何 modules/*。

export const ESIGN_PORT = Symbol.for("wl.adapters.esign.ESignPort");

export interface ESignSigner {
  readonly nameMasked: string;
  readonly blinding: string;
  readonly mobileMaskedRef: string;
}

export interface CreateContractParams {
  readonly templateCode: string;
  readonly signers: readonly ESignSigner[];
  readonly params: Readonly<Record<string, string>>;
}

export interface CreateContractResult {
  readonly contractId: string;
  readonly signUrl: string;
}

export type ContractEventType = "SIGNED" | "REJECTED" | "EXPIRED";

export interface ContractEvent {
  readonly id: string;
  readonly contractId: string;
  readonly type: ContractEventType;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface ESignPort {
  createContract(params: CreateContractParams): Promise<CreateContractResult>;
  /** 验签失败返回 null（控制器回 401 且不落库）。 */
  verifyCallback(
    headers: Readonly<Record<string, string>>,
    rawBody: Buffer,
  ): Promise<ContractEvent | null>;
  archive(contractId: string): Promise<{ archived: boolean }>;
}
