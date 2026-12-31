// apps/api/test/rls/vitest.rls.config.ts —— 真实 PostgreSQL 越权门禁（禁止 mock）
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// 默认本机 docker compose；CI/容器内用 TEST_DATABASE_URL 显式覆盖（db-init-test.sh 的库名与口令不同）
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://app_business:wl_local_dev@127.0.0.1:5432/wl_dev?schema=public";

export default defineConfig({
  cacheDir: "node_modules/.vite",
  resolve: {
    alias: {
      "@wl/shared": fileURLToPath(new URL("../../../../packages/shared/src/index.ts", import.meta.url)),
    },
  },
  test: {
    include: ["apps/api/test/rls/**/*.test.ts"],
    pool: "forks",
    fileParallelism: false,
    testTimeout: 30_000,
    env: {
      NODE_ENV: "local",
      DATABASE_URL: TEST_DB_URL,
      DATABASE_URL_BUSINESS: TEST_DB_URL,
      REDIS_URL: "redis://127.0.0.1:6379",
      RATE_LIMIT_STORE: "memory",
      S3_ENDPOINT: "http://127.0.0.1:8333",
      S3_BUCKET_PRIVATE: "wl-private",
      JWT_SECRET: "rls-test-jwt-secret-0123456789abcdef",
      WECHAT_APPID: "wx rls-test",
      PII_HMAC_KEY: "rls-test-pii-hmac-0123456789abcdef",
    },
  },
});
