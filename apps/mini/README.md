# apps/mini —— 微信小程序端（原生微信小程序，零第三方依赖）

- 当前状态：**原生微信小程序**（无 uni-app / vue / vite 依赖，`package.json` 无任何 `dependencies`/`devDependencies`），W2 已落登录页（`src/pages/login/*`）、首页占位（`src/pages/index/*`）与会话/请求工具（`src/platform/{session,request}.js`）。
- 目录约定（`project.config.json` 的 `miniprogramRoot` 指向 `src/`）：
  - `src/app.{js,json,wxss}`、`src/sitemap.json`：小程序入口与全局配置
  - `src/pages/<页面>/{index.js,index.json,index.wxml,index.wxss}`：页面四件套
  - `src/platform/*`：三端差异层（会话存储、请求封装，统一 `wx.*` 调用；页面内禁止平台判断）
- 打开方式：微信开发者工具 → 导入项目 → 选择 `apps/mini` 目录（AppID 先用测试号/`touristappid`，正式 AppID 待公司注册与微信认证后替换）。
- 认证约定：登录调用 `POST /v1/auth/wechat`（`{ code }`），响应 `{ token, expiresInSeconds, csrfToken }` 存本地；后续请求带 `Authorization: Bearer <token>` 与 `x-csrf-token`（Bearer 认证不受 CSRF 限制，双提交头仅作兼容）。
- 合规约束：已移除 uni-app 依赖，不再涉及 DCloud 许可/Runtime 闭源/官方打包约束；如后续引入任何第三方 npm 包，须登记到 `docs/w0-evidence/03-uni-app许可与插件核查.md`（已改写为客户端依赖许可核查）并重跑 `npm run notices:gen`。
