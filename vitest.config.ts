// vitest.config.ts —— 纯逻辑与模块单元测试；RLS 用例走 apps/api/test/rls/vitest.rls.config.ts
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  cacheDir: "node_modules/.vite",
  resolve: {
    alias: {
      "@wl/shared": fileURLToPath(new URL("./packages/shared/src/index.ts", import.meta.url)),
    },
  },
  test: {
    pool: "forks",
    fileParallelism: false, // Windows 下 Vitest 1.6 并发写 SSR 缓存会 EPERM
    include: [
      "packages/shared/src/**/*.test.ts",
      "apps/api/src/**/*.spec.ts",
      "apps/api/test/unit/**/*.test.ts",
    ],
    exclude: ["apps/api/test/rls/**", "node_modules/**", "dist/**"],
    environment: "node",
    coverage: {
      provider: "v8",
      reporter: ["text"],
      include: ["packages/shared/src/**", "apps/api/src/**"],
    },
  },
});
