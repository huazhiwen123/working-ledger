# W0 留证 03：uni-app 许可与插件核查

- 责任：技术 + 法务
- 关联门禁：提审前置（W11 App 打包）
- 当前状态：**部分完成（技术侧已引入 uni-app、锁定版本、重生成 notices、插件清单已填；仅缺法务书面确认）→ W0 验收暂不通过**

## 核查结论（依据官方许可协议，2026-12-31 查）

- 来源：uni-app 使用许可协议 https://uniapp.dcloud.net.cn/license.html 、https://dcloud.io/license/uni-app.html
- **开源部分**：uni-app 开源源码遵循 **Apache-2.0**，可免费下载、使用、修改、分发。
- **闭源部分**：Runtime / SDK 知识产权归 DCloud；内嵌 Runtime 时该部分仍属 DCloud，不得破解、反编译、逆向、替换或删改非开源部分。
- **打包限制（关键）**：使用 uni-app 开发 App，**只能使用 DCloud 官方云打包或离线 SDK 打包**，不得使用第三方 App 打包平台；本项目 W11 验收亦明确「仅 DCloud 官方打包」。
- **插件**：框架许可不覆盖插件（含插件市场付费/商业插件），需逐个核对插件许可与是否含盗版/试用期检测；商业插件须留存购买凭证。
- **隐私**：DCloud 会上报异常日志、升级检测、开发者/应用归属校验、商业插件盗版检测等有限信息（见协议「隐私条款」）。

## 仓库现状（2026-12-31 更新）

- `apps/mini/package.json` 已建并**锁定 uni-app 版本** `3.0.0-5030920261208003`（非 alpha 稳定线），依赖：`@dcloudio/uni-app`、`@dcloudio/uni-components`、`@dcloudio/uni-mp-weixin`、`vue@3.4.21`；devDependencies：`@dcloudio/vite-plugin-uni`、`@dcloudio/types@3.4.31`、`vite@5.2.8`（uni-app 要求的 peer 版本）。`src/` 仍为 `.gitkeep` 占位，页面与 `main.ts`/`App.vue`/`pages.json`/`manifest.json`/`vite.config.ts` 在 W2/W11 补齐（见 `apps/mini/README.md`）。
- `THIRD_PARTY_NOTICES.md` 已重新生成（`npm run notices:gen`）：**855 个包、14 种许可**（MIT 732 / ISC 45 / Apache-2.0 41 等），已包含全部 `@dcloudio/*` 包（Apache-2.0）；新增依赖后须再重跑。
- 未引入任何插件市场插件或商业插件；无 App 打包产物。

## 待办（W0 闭环所需）

- [x] 在 `apps/mini/package.json` 锁定 uni-app 版本，并重新生成 `THIRD_PARTY_NOTICES.md`
- [x] 插件逐个登记（名称、版本、来源、许可/凭证、是否含原生代码）→ 见下表
- [ ] 法务书面确认：Apache-2.0 使用方式、Runtime 闭源边界、仅 DCloud 官方打包的流程承诺（放 `docs/w0-evidence/attachments/03-legal-confirm-*`）
- [ ] CI/流程约束：发版脚本禁止第三方打包工具；提审前核对 `THIRD_PARTY_NOTICES.md` 已更新（W11 加发版脚本时落地）

## 插件清单（2026-12-31 已填）

| 插件/组件 | 版本 | 来源 | 许可/凭证 | 用途 | 是否官方/合规 |
|---|---|---|---|---|---|
| `@dcloudio/uni-app` | 3.0.0-5030920261208003 | npm 官方源（dependencies） | Apache-2.0（见 `THIRD_PARTY_NOTICES.md`） | uni-app 运行时核心 | DCloud 官方，合规 |
| `@dcloudio/uni-components` | 3.0.0-5030920261208003 | npm（dependencies） | Apache-2.0 | 内置组件库 | DCloud 官方，合规 |
| `@dcloudio/uni-mp-weixin` | 3.0.0-5030920261208003 | npm（dependencies） | Apache-2.0 | 微信小程序平台编译/运行 | DCloud 官方，合规 |
| `@dcloudio/vite-plugin-uni` | 3.0.0-5030920261208003 | npm（devDependencies） | Apache-2.0 | 构建插件（`uni` CLI） | DCloud 官方，合规 |
| `@dcloudio/types` | 3.4.31 | npm（devDependencies） | Apache-2.0 | TypeScript 类型声明 | DCloud 官方，合规 |
| `vue` | 3.4.21 | npm（dependencies） | MIT | 视图框架 | 开源，非 DCloud |
| `vite` | 5.2.8 | npm（devDependencies） | MIT | 构建工具（uni-app 要求 5.2.8） | 开源，非 DCloud |
| 插件市场插件 / 商业插件 | — | — | — | **当前未引入**（引入前须先登记并留凭证） | 无 |

## 留证归档要求

- 法务确认文件放入 `docs/w0-evidence/attachments/`（前缀 `03-legal-confirm-`），并在 `docs/w0-evidence/复验回填表.md` 填写；放好后跑 `npm run w0:check`。
- 未取得法务确认前：W0 第 3 项仍判不通过，**W11 提审前置未满足**。

## 空白回填表：法务书面确认（打印/填写用，非留证）

> 填完并签字/盖章后另存为 `attachments/03-legal-confirm-<YYYYMMDD>.*`；本表本身不得放入 `attachments/`。

| 字段 | 填写 |
|---|---|
| 出具方（法务 / 外部律所全称） | |
| 经办人 / 执业证号 | |
| 出具日期 | |
| 确认 1：uni-app 开源部分 Apache-2.0，可商用、修改、分发，无 copyleft 义务（是/否） | |
| 确认 2：Runtime/SDK 闭源部分知识产权归 DCloud，不破解、不反编译、不替换（是/否） | |
| 确认 3：App 仅使用 DCloud 官方云打包或离线 SDK 打包，不使用第三方打包平台（是/否） | |
| 确认 4：插件清单（7 个 npm 包 + 无插件市场/商业插件）与 `THIRD_PARTY_NOTICES.md` 一致（是/否） | |
| 确认 5：DCloud 隐私条款（异常日志/升级检测/归属校验）已阅并接受（是/否） | |
| 限制 / 前置条件 | |
| 签字或盖章（是/否） | |
| 附件文件名 | `03-legal-confirm-________.*` |
