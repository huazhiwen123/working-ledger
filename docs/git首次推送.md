# git 首次推送（Windows 本机 → GitHub）

> 当前状态：`D:\WBdata\真工明账-工程初始化包` 已是 git 仓库，分支 `main`，首个提交 `47a08a7`，**尚未配置远端、未 push**。
> 本文只覆盖「首次把仓库推上去并确认 CI 实跑」这一段，后续日常开发流程不在此列。

## 1. 推送前三项确认

### 1.1 作者身份（必改）

初始化时本机没有全局 git 身份，仓库级暂用了占位邮箱 `huazhiwen@localhost`。改为真实邮箱后再推，避免 GitHub 上提交不归属你的账号：

```bash
cd "D:/WBdata/真工明账-工程初始化包"
git config user.name  "你的名字"
git config user.email "你的真实邮箱"
git commit --amend --reset-author --no-edit   # 把首个提交的作者一起改掉
```

### 1.2 确认没有密钥入库

`.gitignore` 已挡住 `node_modules/`、`dist/`、`coverage/`、`.env`、`.env.prod`、`infra/secrets/*`、`infra/nginx/certs/*`、`*.tsbuildinfo`，只保留两个 `.gitkeep` 占位。推前自查一遍：

```bash
git ls-files | grep -Ei 'secret|cert|\.env|\.pem|\.key'
# 预期只出现：.env.example、infra/secrets/.gitkeep、infra/nginx/certs/.gitkeep
```

`infra/secrets/pg_pwd.txt` 等口令文件只在部署机生成，**永远不进仓库**。

### 1.3 本地门禁先绿

```bash
npm run verify
# = typecheck → lint → test → db:init:test:local（临时空库：四层迁移 + 16 条 test:rls）→ depcruise
```

预期末行 `no dependency violations found`，exit 0。这一条与 CI 跑的是同一条命令。

## 2. 在 GitHub 建空仓库

- 网页 New repository：填名字（如 `working-ledger`），可见性按需，**不要勾选** Add README / .gitignore / License——本仓库已有同名文件，勾了首推会冲突。
- 记下地址：SSH `git@github.com:<org>/<repo>.git` 或 HTTPS `https://github.com/<org>/<repo>.git`。

## 3. 配远端并推送

SSH（推荐，先确认本机有 key）：

```bash
ssh -T git@github.com          # 首次会问是否信任指纹，输入 yes；能看到 Hi <user>! 即可
git remote add origin git@github.com:<org>/<repo>.git
git push -u origin main
```

HTTPS（没有 SSH key 时用，密码处填 Personal Access Token，勾 `repo` 权限）：

```bash
git remote add origin https://github.com/<org>/<repo>.git
git push -u origin main
```

推完 `git remote -v` 应显示 origin 的 fetch/push 两行，`git status` 显示 `Your branch is up to date with 'origin/main'`。

## 4. 首推后确认 CI 实跑

- 网页：仓库 → Actions → 左侧 `verify` → 点最新一次 run。
- 或命令行（装了 GitHub CLI 的话）：`gh run watch`。
- 预期 4 个步骤：
  1. `npm ci`
  2. 确保 `psql`（`ubuntu-latest` 自带则跳过；缺失时 apt 安装）
  3. `npm run verify`（env `WL_RUNNER=host`、`PG_IMAGE=postgres:15`：临时空库 `postgres:15` → 四层迁移 → `test:rls` 16 条 → 删库）
  4. `npm run -s sdk:gen && git diff --exit-code packages/sdk`

预期结论：全绿，耗时约 1—3 分钟（含拉取 `postgres:15` 镜像）。

### 失败排查对照

| 现象 | 原因 | 处理 |
|---|---|---|
| 第 3 步 `host 模式缺少 psql` | runner 未装 psql 且 apt 兜底失败 | 看第 2 步日志；可在 workflow 里把兜底改成固定 `apt-get install -y postgresql-client` |
| 拉取 `postgres:15` 超时/失败 | Docker Hub 网络抖动 | 重跑该 job；或临时把 `PG_IMAGE` 换成 `postgres:17-alpine`（行为已验证一致，但 CI 口径仍应回到 15） |
| 第 4 步 `git diff --exit-code` 非空 | `packages/sdk` 生成物与源码不一致 | 本地跑 `npm run sdk:gen`，把变更提交后再推 |
| 第 3 步 `临时 PostgreSQL 启动失败（端口 …）` | runner 上 20000—40000 端口全被占（极少见） | 重跑；仍失败则排查 runner 端口占用 |
| `npm ci` 阶段 EBADENGINE | 本机 Node 22 装依赖的警告 | CI 固定 Node 20，不影响；本机忽略即可 |

## 5. 推上去之后的两条约定

1. **`main` 开分支保护**：Settings → Branches → 要求 `verify` 通过才能合并，禁止直接 push（首推例外）。
2. **口令不进仓库**：`infra/secrets/`、`infra/nginx/certs/` 在服务器上生成，仓库里只有 `.gitkeep`。
