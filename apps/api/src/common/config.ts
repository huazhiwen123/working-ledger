// apps/api/src/common/config.ts —— 代码 3-5（配置即契约）
import { z } from "zod";

const Env = z.object({
  NODE_ENV: z.enum(["local", "staging", "prod"]),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().url(),
  // 业务连接串必须带 app_business 角色，防止用迁移账号绕过 RLS
  DATABASE_URL_BUSINESS: z.string().url().refine(
    (u) => new URL(u).username === "app_business",
    "业务连接必须使用 app_business 角色",
  ),
  REDIS_URL: z.string().url(),
  S3_ENDPOINT: z.string().url(),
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
});

export type AppConfig = z.infer<typeof Env>;

export function loadConfig(raw: NodeJS.ProcessEnv): AppConfig {
  const parsed = Env.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => ` - ${i.path.join(".")}: ${i.message}`);
    throw new Error(`CONFIG_INVALID:\n${lines.join("\n")}`);
  }
  if (parsed.data.PII_HMAC_KEY === parsed.data.JWT_SECRET) {
    throw new Error("CONFIG_INVALID: PII_HMAC_KEY 禁止与 JWT_SECRET 复用");
  }
  if (parsed.data.NODE_ENV === "prod" && parsed.data.DATABASE_URL.includes("localhost")) {
    throw new Error("CONFIG_INVALID: prod 环境不允许指向 localhost");
  }
  if (parsed.data.NODE_ENV === "prod" && !parsed.data.WECHAT_APPSECRET) {
    throw new Error("CONFIG_INVALID: prod 环境必须配置 WECHAT_APPSECRET");
  }
  if (parsed.data.NODE_ENV === "prod" && parsed.data.AUTH_DIRECTORY !== "db") {
    throw new Error("CONFIG_INVALID: prod 环境 AUTH_DIRECTORY 必须为 db");
  }
  if (parsed.data.NODE_ENV === "prod" && parsed.data.AUTH_DEV_LOGIN) {
    throw new Error("CONFIG_INVALID: prod 环境禁止开启 AUTH_DEV_LOGIN");
  }
  return parsed.data;
}
