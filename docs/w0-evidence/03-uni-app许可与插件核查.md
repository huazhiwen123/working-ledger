# W0 留证 03：客户端依赖与许可核查（原 uni-app，已改用原生微信小程序）

- 责任：技术（原需法务，已随 uni-app 移除而不再适用）
- 关联门禁：客户端第三方依赖许可（提审/发版前置）
- 当前状态：**已通过（2026-12-31：改用原生微信小程序，零第三方依赖，无闭源 Runtime/插件/打包限制，无需法务书面确认）**

## 决策记录（2026-12-31）

- 原方案：`apps/mini` 使用 uni-app `3.0.0-5030920261208003`（Vue3）构建微信小程序，需法务确认 Apache-2.0 用法、Runtime 闭源边界与仅 DCloud 官方打包。
- 阻塞：uni-app 稳定线与 alpha 线均把 `vite` 精确锁在 `5.2.8`（peer 精确匹配），该版本落在 `vite` critical 通告范围内（修复需 `vite >= 6.4.6`）；实测用 `overrides` 强升 `vite 6.4.6` 后 uni-app 构建插件不兼容（`estree-walker` 解析失败等），无法在保留 uni-app 的前提下清零漏洞。
- 决策：**移除 uni-app/vue/vite 全部依赖，改用原生微信小程序**（`apps/mini/src` 下 WXML/WXSS/JS 四件套 + `project.config.json`），`apps/mini/package.json` 无任何 `dependencies` / `devDependencies`。
- 影响：`npm audit --omit=dev` 从 36 个（critical 1 / high 18）降为 **0 个**；`THIRD_PARTY_NOTICES.md` 从 855 包 / 14 种许可降至 **458 包 / 10 种许可**（仅剩后端 API 与共享包）；`scripts/audit-baseline.json` 已删除，`audit:check` 改为 `--strict` 全量硬门禁。W11 的 App 打包方案需另行选型（不再受 DCloud 官方打包约束）。

## 核查结论

- 小程序端为**原生微信小程序**，零第三方 npm 依赖、零插件市场插件、零闭源 SDK 内嵌；仅使用微信官方小程序基础库与 `wx.*` API（遵循微信小程序平台规则）。
- 仓库内全部第三方 npm 包均属于后端 API（NestJS / Prisma / zod 等）与共享包（`packages/shared`），清单见 `THIRD_PARTY_NOTICES.md`（458 包 / 10 种许可，MIT 367 / Apache-2.0 43 / ISC 24 / BSD-3-Clause 10 / BSD-2-Clause 9 等），无 copyleft 传染性许可。
- 原 uni-app 相关法务确认（Apache-2.0 用法、Runtime 闭源边界、仅 DCloud 官方打包）**不再适用**，`attachments/03-legal-confirm-*` 不再需要。

## 仓库现状（2026-12-31 更新）

- `apps/mini/package.json`：无 `dependencies` / `devDependencies`（原生小程序）。
- `apps/mini/project.config.json`：`miniprogramRoot` 指向 `src/`；`appid` 暂用 `touristappid`，正式 AppID 待公司注册 + 微信认证后替换。
- 小程序代码：`src/pages/login/*`（登录页）、`src/pages/index/*`（首页占位）、`src/platform/{session,request}.js`（会话/请求封装，Bearer + `x-csrf-token`）。
- `THIRD_PARTY_NOTICES.md`：`npm run notices:gen` 重生成 **458 包 / 10 种许可**，不含任何 `@dcloudio/*` 包。
- 未引入任何插件市场插件或商业插件；无 App 打包产物。

## 待办

- [x] 移除 uni-app / vue / vite 依赖，改用原生微信小程序
- [x] 重生成 `THIRD_PARTY_NOTICES.md` 并确认无 `@dcloudio/*` 残留
- [x] `npm audit --omit=dev` 清零（0 critical / 0 high / 0 moderate / 0 low），删除审计基线并启用 `--strict`
- [x] 复核 `apps/mini/package.json` 保持零第三方依赖（`npm run w0:check` 第 3 项自动核对）

## 插件/依赖清单（2026-12-31）

| 插件/组件 | 版本 | 来源 | 许可/凭证 | 用途 | 是否官方/合规 |
|---|---|---|---|---|---|
| 无（原生微信小程序） | — | — | 无第三方依赖 | — | 无需核查 |
