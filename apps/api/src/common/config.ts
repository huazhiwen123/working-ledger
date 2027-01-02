// apps/api/src/common/config.ts —— 代码 3-5（配置即契约）
import { z } from "zod";

/** W6 超期升级默认值：SLA 72 小时（1—720），sweep 间隔 60 秒（0=关闭）。 */
export const DEFAULT_DISPUTE_SLA_HOURS = 72;
export const DEFAULT_DISPUTE_SWEEP_INTERVAL_SECONDS = 60;

/** 注入令牌：W6 争议运行配置（slaHours / sweepIntervalSeconds）。 */
export const DISPUTE_CONFIG = Symbol("DISPUTE_CONFIG");

export interface DisputeRuntimeConfig {
  readonly slaHours: number;
  readonly sweepIntervalSeconds: number;
}

const disputeSlaHoursSchema = z.coerce.number().int().min(1).max(720).default(DEFAULT_DISPUTE_SLA_HOURS);
const disputeSweepIntervalSchema = z.coerce
  .number()
  .int()
  .min(0)
  .max(86_400)
  .default(DEFAULT_DISPUTE_SWEEP_INTERVAL_SECONDS);

const DisputeConfigEnv = z.object({
  DISPUTE_SLA_HOURS: disputeSlaHoursSchema,
  DISPUTE_SWEEP_INTERVAL_SECONDS: disputeSweepIntervalSchema,
});

const Env = z.object({
  NODE_ENV: z.enum(["local", "staging", "prod"]),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.url(),
  // 业务连接串必须带 app_business 角色，防止用迁移账号绕过 RLS
  DATABASE_URL_BUSINESS: z.url().refine(
    (u) => new URL(u).username === "app_business",
    "业务连接必须使用 app_business 角色",
  ),
  REDIS_URL: z.url(),
  S3_ENDPOINT: z.url(),
  S3_BUCKET_PRIVATE: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  WECHAT_APPID: z.string().startsWith("wx"),
  // 小程序 AppSecret：本地/测试可缺省（走 fake 端口），prod 必须配置
  WECHAT_APPSECRET: z.string().min(1).optional(),
  WECHAT_PAY_MCHID: z.string().optional(),
  PII_HMAC_KEY: z.string().min(32), // 盲索引用，禁止与 JWT_SECRET 复用
  AI_MONTHLY_CAP_CNY: z.coerce.number().default(300),
  // W2 身份目录：db（member 表，prod 唯一允许）| memory（仅本地单测）
  AUTH_DIRECTORY: z.enum(["db", "memory"]).default("db"),
  // 开发登录入口 POST /v1/auth/session：默认关闭（404）；仅 local/test 可开，prod 置 true 启动即失败
  AUTH_DEV_LOGIN: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  // W2/L6 会话存储：db（app_session 表，prod 唯一允许）| memory（仅本地单测）
  SESSION_STORE: z.enum(["db", "memory"]).default("db"),
  // L6 登录限流：每 IP 每路由 60 秒内最大请求数（/v1/auth/session 与 /v1/auth/wechat）
  LOGIN_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(20),
  // L6 登录限流存储：redis（多副本共享滑动窗口，prod 唯一允许）| memory（仅本地单测）
  RATE_LIMIT_STORE: z.enum(["redis", "memory"]).default("redis"),
  // W6 超期升级：SLA 小时数（1—720）与 sweep 间隔秒数（0=关闭）
  DISPUTE_SLA_HOURS: disputeSlaHoursSchema,
  DISPUTE_SWEEP_INTERVAL_SECONDS: disputeSweepIntervalSchema,
});

export type AppConfig = z.infer<typeof Env>;

function assertProdRules(cfg: AppConfig): void {
  if (cfg.NODE_ENV !== "prod") return;
  if (cfg.DATABASE_URL.includes("localhost")) {
    throw new Error("CONFIG_INVALID: prod 环境不允许指向 localhost");
  }
  if (!cfg.WECHAT_APPSECRET) throw new Error("CONFIG_INVALID: prod 环境必须配置 WECHAT_APPSECRET");
  if (cfg.AUTH_DIRECTORY !== "db") throw new Error("CONFIG_INVALID: prod 环境 AUTH_DIRECTORY 必须为 db");
  if (cfg.AUTH_DEV_LOGIN) throw new Error("CONFIG_INVALID: prod 环境禁止开启 AUTH_DEV_LOGIN");
  if (cfg.SESSION_STORE !== "db") throw new Error("CONFIG_INVALID: prod 环境 SESSION_STORE 必须为 db");
  if (cfg.RATE_LIMIT_STORE !== "redis") throw new Error("CONFIG_INVALID: prod 环境 RATE_LIMIT_STORE 必须为 redis");
}

/** W6 超期升级独立解析（只读两个可选字段，缺省用默认值；非法值 CONFIG_INVALID）。 */
export function loadDisputeConfig(raw: NodeJS.ProcessEnv = process.env): DisputeRuntimeConfig {
  const parsed = DisputeConfigEnv.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => ` - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`CONFIG_INVALID:\n${lines.join("\n")}`);
  }
  return {
    slaHours: parsed.data.DISPUTE_SLA_HOURS,
    sweepIntervalSeconds: parsed.data.DISPUTE_SWEEP_INTERVAL_SECONDS,
  };
}

export function loadConfig(raw: NodeJS.ProcessEnv): AppConfig {
  const parsed = Env.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => ` - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`CONFIG_INVALID:\n${lines.join("\n")}`);
  }
  if (parsed.data.PII_HMAC_KEY === parsed.data.JWT_SECRET) {
    throw new Error("CONFIG_INVALID: PII_HMAC_KEY 禁止与 JWT_SECRET 复用");
  }
  assertProdRules(parsed.data);
  return parsed.data;
}
