# apps/mini —— 微信小程序端（uni-app Vue3）

- 当前状态：**已引入 uni-app 依赖并锁定版本**（W0 第 3 项技术侧留证）；W2 已落登录页骨架（`src/pages/login/index.vue`）与会话/请求工具（`src/platform/{session,request}.ts`），`src/main.ts`、`App.vue`、`pages.json`、`manifest.json`、`vite.config.ts` 留 W11 补齐。
- 依赖锁定（`package.json`，全部为 DCloud 官方 npm 包 + 开源依赖，无插件市场插件）：

| 包 | 版本 | 许可 |
|---|---|---|
| `@dcloudio/uni-app` | `3.0.0-5030920261208003` | Apache-2.0 |
| `@dcloudio/uni-components` | `3.0.0-5030920261208003` | Apache-2.0 |
| `@dcloudio/uni-mp-weixin` | `3.0.0-5030920261208003` | Apache-2.0 |
| `@dcloudio/vite-plugin-uni` | `3.0.0-5030920261208003`（dev） | Apache-2.0 |
| `@dcloudio/types` | `3.4.31`（dev） | Apache-2.0 |
| `vue` | `3.4.21` | MIT |
| `vite` | `5.2.8`（dev，uni-app 要求的 peer 版本） | MIT |

- 构建命令（待 W2 补 `src/main.ts`、`App.vue`、`pages.json`、`manifest.json`、`vite.config.ts` 后可用）：
  `npm run dev:mp-weixin -w @wl/mini` / `npm run build:mp-weixin -w @wl/mini`。
- 合规约束：App 端只允许 **DCloud 官方云打包或离线 SDK 打包**，禁止第三方打包平台；引入任何插件市场插件前须登记到 `docs/w0-evidence/03-uni-app许可与插件核查.md` 并留许可/购买凭证；依赖变更后重跑 `npm run notices:gen`。
