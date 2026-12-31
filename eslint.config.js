// eslint.config.js（V2.0 约束规则 + ESLint 9 flat config 可运行修正）
import { fileURLToPath } from "node:url";
import js from "@eslint/js";
import tseslint from "typescript-eslint";

const tsStrict = tseslint.configs.strictTypeChecked.map((block) => ({
  ...block,
  files: ["**/*.ts"],
}));

export default tseslint.config(
  {
    // packages/sdk/src/types.ts 是 scripts/gen-sdk.mjs 的生成物（@generated，禁止手改），
    // 由 sdk:gen 里的 tsc --noEmit 校验，不参与手写代码的体积/风格规则。
    ignores: ["**/dist/**", "**/node_modules/**", "**/coverage/**", "packages/sdk/src/types.ts"],
  },
  js.configs.recommended,
  {
    files: ["**/*.js", "**/*.mjs"],
    languageOptions: {
      globals: {
        console: "readonly", process: "readonly", module: "readonly",
        URL: "readonly", Buffer: "readonly",
      },
    },
  },
  {
    files: ["apps/mini/**/*.js"],
    languageOptions: {
      globals: {
        wx: "readonly", Page: "readonly", App: "readonly", getApp: "readonly", require: "readonly",
      },
    },
  },
  ...tsStrict,
  {
    files: ["**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: fileURLToPath(new URL(".", import.meta.url)),
      },
    },
    rules: {
      // A7：文件与函数体积
      "max-lines": ["error", { max: 300, skipBlankLines: true, skipComments: true }],
      "max-lines-per-function": ["error", { max: 50, skipBlankLines: true }],
      "complexity": ["error", 12],

      // A1：金额只走 Money 工具，禁止浮点参与金额运算
      "no-restricted-syntax": ["error",
        { selector: "BinaryExpression[operator=/^[*/]$/] > MemberExpression[property.name=/^(amount|fee|price|total)/]",
          message: "金额禁止乘除浮点，请使用 @wl/shared/money" },
        { selector: "CallExpression[callee.property.name='toFixed']",
          message: "金额禁止 toFixed，请使用 formatMoney()" }],

      // A2/A5：前端不得自带 HTTP 客户端
      "no-restricted-imports": ["error", { patterns: [
        { group: ["axios", "node-fetch", "undici"], message: "统一走 @wl/sdk" }]}],

      // 宪法第 5 节：默认拒绝项
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      // NestJS @Module() 按框架约定为空类，仅允许带装饰器的空类
      "@typescript-eslint/no-extraneous-class": ["error", { allowWithDecorator: true }]
    }
  }
);
