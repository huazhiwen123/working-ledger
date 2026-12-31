# infra/test/Dockerfile —— 本地一键脚本（scripts/local-db-e2e.sh）的测试运行镜像
# 只包含跑四层迁移 + RLS 门禁所需的工具；依赖装在命名卷里，不污染宿主 node_modules
FROM node:20-alpine
RUN apk add --no-cache bash postgresql-client openssl libc6-compat
WORKDIR /app
