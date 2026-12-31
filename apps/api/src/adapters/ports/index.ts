// apps/api/src/adapters/ports/index.ts
// 7 个适配器端口的统一入口与 DI Token 清单（第一批 VS Code 文件）。
// 核心 5 端口：pay / realname / esign / storage / notify（V2.0 原定）。
// 合规边界 2 端口：settlement（结算凭证只读核验）/ tax（净额收入外包交付）。
// 目录约定：每个端口三件套 *.port.ts / *.real.ts / *.fake.ts 缺一不可（规范 R6）。
// 依赖纪律 R4：adapters 只依赖 common 与自身类型，不得 import 任何 modules/*。

export {
  WECHAT_PORT,
  type WechatPort,
  type PayEvent,
  type CreateOrderParams,
} from "../pay/pay.port.js";
export {
  REALNAME_PORT,
  type RealNamePort,
  type BlindingRef,
} from "../realname/realname.port.js";
export {
  ESIGN_PORT,
  type ESignPort,
  type ContractEvent,
} from "../esign/esign.port.js";
export {
  STORAGE_PORT,
  MAX_SIGNED_URL_TTL_SECONDS,
  DEFAULT_SIGNED_URL_TTL_SECONDS,
  type StoragePort,
} from "../storage/storage.port.js";
export {
  NOTIFY_PORT,
  type NotifyPort,
} from "../notify/notify.port.js";
export {
  SETTLEMENT_EVIDENCE_PORT,
  type SettlementEvidencePort,
  type SettlementEvidence,
} from "../settlement/settlement.port.js";
export {
  TAX_COMPLIANCE_PORT,
  type TaxCompliancePort,
  type TaxExportBatch,
} from "../tax/tax.port.js";

/** 端口三件套清单；CI 可据此断言每个端口的 real/fake 实现齐备。 */
export const PORT_DIRECTORIES = [
  "pay",
  "realname",
  "esign",
  "storage",
  "notify",
  "settlement",
  "tax",
] as const;

export type PortDirectory = (typeof PORT_DIRECTORIES)[number];
