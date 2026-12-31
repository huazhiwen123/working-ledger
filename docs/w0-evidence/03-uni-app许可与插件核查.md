# W0 留证 03：uni-app 许可与插件核查

- 责任：技术 + 法务
- 关联门禁：提审前置（W11 App 打包）
- 当前状态：**部分完成（技术侧已核查并落盘；缺法务书面确认与引入后的插件清单）→ W0 验收暂不通过**

## 核查结论（依据官方许可协议，2026-12-31 查）

- 来源：uni-app 使用许可协议 https://uniapp.dcloud.net.cn/license.html 、https://dcloud.io/license/uni-app.html
- **开源部分**：uni-app 开源源码遵循 **Apache-2.0**，可免费下载、使用、修改、分发。
- **闭源部分**：Runtime / SDK 知识产权归 DCloud；内嵌 Runtime 时该部分仍属 DCloud，不得破解、反编译、逆向、替换或删改非开源部分。
- **打包限制（关键）**：使用 uni-app 开发 App，**只能使用 DCloud 官方云打包或离线 SDK 打包**，不得使用第三方 App 打包平台；本项目 W11 验收亦明确「仅 DCloud 官方打包」。
- **插件**：框架许可不覆盖插件（含插件市场付费/商业插件），需逐个核对插件许可与是否含盗版/试用期检测；商业插件须留存购买凭证。
- **隐私**：DCloud 会上报异常日志、升级检测、开发者/应用归属校验、商业插件盗版检测等有限信息（见协议「隐私条款」）。

## 仓库现状

- `apps/mini/` 目前仅有目录骨架（`src/pages/.gitkeep`、`src/platform/.gitkeep`），**尚未引入 uni-app 依赖与 `package.json`**，因此暂无插件清单、无 App 打包产物。
- 已生成 `THIRD_PARTY_NOTICES.md`（`npm run notices:gen`，当前 446 个 npm 包 / 9 种许可，MIT 381、ISC 24、Apache-2.0 20 等），覆盖现有依赖许可；引入 uni-app 及插件后须重新生成并补充本节清单。

## 待办（W0 闭环所需）

- [ ] W2/W11 引入 uni-app 时，在 `apps/mini/package.json` 锁定版本，并在 `THIRD_PARTY_NOTICES.md` 重新生成
- [ ] 插件逐个登记（名称、版本、来源、许可/购买凭证、是否含原生代码），形成下表
- [ ] 法务书面确认：Apache-2.0 使用方式、Runtime 闭源边界、仅 DCloud 官方打包的流程承诺
- [ ] CI/流程约束：发版脚本禁止第三方打包工具；提审前核对 `THIRD_PARTY_NOTICES.md` 已更新

## 插件清单（待引入后填写）

| 插件/组件 | 版本 | 来源 | 许可/凭证 | 用途 | 是否官方/合规 |
|---|---|---|---|---|---|
| （待填） | | | | | |

## 留证归档要求

- 法务确认文件放入 `docs/w0-evidence/attachments/`，并在 `docs/W0留证与验收.md` 勾选。
