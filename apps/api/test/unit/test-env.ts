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
  });
}
