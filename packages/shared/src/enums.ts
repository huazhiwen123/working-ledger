// packages/shared/src/enums.ts —— 代码 5-3（前后端共用，与 schema.prisma 枚举同名）
// 状态机枚举以 apps/api/prisma/schema.prisma 为唯一事实源。

export const BillingCategory = {
  SAAS_SUBSCRIPTION: "SAAS_SUBSCRIPTION",
  RPO_SERVICE_FEE: "RPO_SERVICE_FEE",
  TXN_DATA_FEE: "TXN_DATA_FEE",
  PERSONAL_TOOL_FEE: "PERSONAL_TOOL_FEE",
} as const;
export type BillingCategory = (typeof BillingCategory)[keyof typeof BillingCategory];

export const PayerType = { FACTORY: "FACTORY", INDIVIDUAL: "INDIVIDUAL" } as const;
export type PayerType = (typeof PayerType)[keyof typeof PayerType];

export const TenantStatus = {
  TRIAL: "TRIAL", ACTIVE: "ACTIVE", SUSPENDED: "SUSPENDED", CLOSED: "CLOSED",
} as const;
export type TenantStatus = (typeof TenantStatus)[keyof typeof TenantStatus];

export const DiffStatus = {
  OPEN: "OPEN", ACCEPTED: "ACCEPTED", DISPUTED: "DISPUTED", RESOLVED: "RESOLVED",
} as const;
export type DiffStatus = (typeof DiffStatus)[keyof typeof DiffStatus];

export const ReconRunStatus = {
  RUNNING: "RUNNING", SUCCEEDED: "SUCCEEDED", SUPERSEDED: "SUPERSEDED", FAILED: "FAILED",
} as const;
export type ReconRunStatus = (typeof ReconRunStatus)[keyof typeof ReconRunStatus];

export const DisputeStatus = {
  OPEN: "OPEN", EVIDENCE: "EVIDENCE", ESCALATED: "ESCALATED", CLOSED: "CLOSED",
} as const;
export type DisputeStatus = (typeof DisputeStatus)[keyof typeof DisputeStatus];

/// 三档套餐（W7 D1；价目快照存 subscription.amount_cents，见 apps/api/src/modules/billing/plans.ts）
export const PlanCode = {
  BASIC: "BASIC", STANDARD: "STANDARD", PRO: "PRO",
} as const;
export type PlanCode = (typeof PlanCode)[keyof typeof PlanCode];

/// 订阅状态机（W7 D3）：PENDING → PAID（支付回调）/ CANCELLED（手动撤单）；PAID/CANCELLED 为 W7 终态
export const SubscriptionStatus = {
  PENDING: "PENDING", PAID: "PAID", CANCELLED: "CANCELLED",
} as const;
export type SubscriptionStatus = (typeof SubscriptionStatus)[keyof typeof SubscriptionStatus];

export const RoleCode = {
  FACTORY_ADMIN: "factory_admin",
  OPERATOR: "operator",
  SUPPLIER: "supplier",
  INDIVIDUAL: "individual",
  PLATFORM_ADMIN: "platform_admin",
} as const;
export type RoleCode = (typeof RoleCode)[keyof typeof RoleCode];

export const PermCode = {
  TIMESHEET_READ: "timesheet.read",
  TIMESHEET_WRITE: "timesheet.write",
  TIMESHEET_IMPORT: "timesheet.import",
  BILLING_READ: "billing.read",
  BILLING_WRITE: "billing.write",
  ADMIN_READ: "admin.read",
  RECON_READ: "recon.read",
  RECON_RUN: "recon.run",
  RECON_EXPORT: "recon.export",
  RECON_RESPOND: "recon.respond",
  DISPUTE_READ: "dispute.read",
  DISPUTE_MANAGE: "dispute.manage",
} as const;
export type PermCode = (typeof PermCode)[keyof typeof PermCode];

/** 默认拒绝：未登记角色不获得任何权限码。W2 登录时按此表展开到 RequestContext。 */
export const ROLE_PERMS: Readonly<Record<string, readonly PermCode[]>> = {
  [RoleCode.FACTORY_ADMIN]: [
    PermCode.TIMESHEET_READ, PermCode.TIMESHEET_WRITE, PermCode.TIMESHEET_IMPORT,
    PermCode.BILLING_READ, PermCode.BILLING_WRITE,
    PermCode.RECON_READ, PermCode.RECON_RUN, PermCode.RECON_EXPORT,
    PermCode.ADMIN_READ,
    PermCode.DISPUTE_READ, PermCode.DISPUTE_MANAGE,
  ],
  [RoleCode.OPERATOR]: [
    PermCode.TIMESHEET_READ, PermCode.TIMESHEET_WRITE, PermCode.TIMESHEET_IMPORT, PermCode.BILLING_READ,
    PermCode.RECON_READ, PermCode.RECON_RUN, PermCode.RECON_EXPORT,
    PermCode.DISPUTE_READ, PermCode.DISPUTE_MANAGE,
  ],
  [RoleCode.SUPPLIER]: [
    PermCode.TIMESHEET_READ, PermCode.TIMESHEET_WRITE, PermCode.TIMESHEET_IMPORT,
    PermCode.RECON_READ, PermCode.RECON_RESPOND,
    PermCode.DISPUTE_READ,
  ],
  [RoleCode.INDIVIDUAL]: [],
  [RoleCode.PLATFORM_ADMIN]: [PermCode.ADMIN_READ],
};
