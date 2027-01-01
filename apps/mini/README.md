# apps/mini —— 微信小程序端（原生微信小程序，零第三方依赖）

- 当前状态：**原生微信小程序**（无 uni-app / vue / vite 依赖，`package.json` 无任何 `dependencies`/`devDependencies`）。W2 落登录页（`src/pages/login/*`）、首页占位（`src/pages/index/*`）与会话/请求工具（`src/platform/{session,request}.js`）；W5（P10）落供应商三页（工作台 / 逐日申报 / 差异清单 / 差异详情）与登录后按角色分流。
- 目录约定（`project.config.json` 的 `miniprogramRoot` 指向 `src/`）：
  - `src/app.{js,json,wxss}`、`src/sitemap.json`：小程序入口与全局配置；`app.json` 的 `pages` 登记全部页面
  - `src/pages/login/index`：微信一键登录 → `GET /v1/auth/me` 判定角色 → supplier 跳 `pages/workbench/index`，其余角色跳 `pages/index/index`
  - `src/pages/workbench/index`：供应商工作台（`supplierBinding.supplierName`、未绑定空态、申报/差异入口、退出）
  - `src/pages/entry/new`：逐日申报（`POST /v1/timesheet/entries`，`DUPLICATE_ENTRY` 按业务提示处理）
  - `src/pages/diffs/index`：差异清单（`GET /v1/recon/diffs`，账期/状态筛选、分页、勾选 OPEN 差异批量确认 `POST /v1/recon/diffs/respond-batch`）
  - `src/pages/diffs/detail`：差异详情与逐条响应（`POST /v1/recon/diffs/:diffId/respond`，确认/争议二选一，争议必填理由 ≤500 字）
  - `src/pages/index/index`：非供应商角色占位页（含退出登录）
  - `src/platform/*`：三端差异层（`config.js` 接口基址、`session.js` 会话存储、`request.js` 请求封装、`api.js` W5 接口封装；统一 `wx.*` 调用，页面内禁止平台判断）
  - `src/utils/*`：展示层纯函数（`format.js` 金额/工时/状态/日期与差异视图模型、`errors.js` 错误信封转可读文案，只认受控 code/detail）
- 打开方式：微信开发者工具 → 导入项目 → 选择 `apps/mini` 目录（AppID 先用测试号/`touristappid`，正式 AppID 待公司注册与微信认证后替换）。
- 接口基址：`src/platform/config.js` 的 `API_BASE` 默认 `https://localhost/api`（直连 compose 的 nginx 入口 `location /api/ → api:3000`，自签证书仅限本地联调：开发者工具需勾选「不校验合法域名……以及 HTTPS 证书」）；部署时改为 `https://<已备案域名>/api` 并加入小程序服务器域名白名单（真机与审核在 W11）。
- 认证约定：登录调用 `POST /v1/auth/wechat`（`{ code }`），响应 `{ token, expiresInSeconds, csrfToken }` 存本地；后续请求带 `Authorization: Bearer <token>` 与 `x-csrf-token`（Bearer 认证不受 CSRF 限制，双提交头仅作兼容）。
- 角色判定：`GET /v1/auth/me` 返回的 `perms` 含 `recon.respond` 即 supplier 会话（该权限码仅授予 supplier，W5 D3）；`supplierBinding` 为 `null` 时工作台显示「未绑定供应商」空态，自助接口由服务端返回 403 `PERM_DENIED`（`detail.reason=SUPPLIER_NOT_BOUND`）。
- 合规约束：已移除 uni-app 依赖，不再涉及 DCloud 许可/Runtime 闭源/官方打包约束；如后续引入任何第三方 npm 包，须登记到 `docs/w0-evidence/03-客户端依赖与许可核查.md`（已改写为客户端依赖许可核查）并重跑 `npm run notices:gen`。页面只提交 `idLast4`（证件后四位），不采集/不展示证件原文与完整手机号（L8）。
