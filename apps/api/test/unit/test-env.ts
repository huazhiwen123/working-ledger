// apps/api/test/unit/test-env.ts —— 测试专用配置（密钥仅用于测试，不得复用生产值）
export const TEST_JWT_SECRET = "unit-test-jwt-secret-0123456789abcdef";
export const TEST_PII_KEY = "unit-test-pii-hmac-0123456789abcdef";

export function installTestEnv(): void {
  Object.assign(process.env, {
    NODE_ENV: "local",
    DATABASE_URL: "postgresql://app_business:test@127.0.0.1:5432/wl_test?schema=public",
    DATABASE_URL_BUSINESS: "postgresql://app_business:test@127.0.0.1:5432/wl_test?schema=public",
    REDIS_URL: "redis://127.0.0.1:6379",
    S3_ENDPOINT: "http://127.0.0.1:8333",
    S3_BUCKET_PRIVATE: "wl-private",
    JWT_SECRET: TEST_JWT_SECRET,
    WECHAT_APPID: "wx unittest",
    PII_HMAC_KEY: TEST_PII_KEY,
    // 单测走内存身份目录 + 允许开发登录入口；prod 校验与默认关闭见 w2-session 用例
    AUTH_DIRECTORY: "memory",
    AUTH_DEV_LOGIN: "true",
    SESSION_STORE: "memory",
    RATE_LIMIT_STORE: "memory",
    LOGIN_RATE_LIMIT_PER_MIN: "20",
  });
}
