# apps/api/Dockerfile —— api 容器镜像（构建上下文 = 仓库根，见 infra/docker-compose.yml）
# 默认 FROM node:24-alpine；Docker Hub 不可达/过慢时可用
#   docker build --build-arg NODE_IMAGE=wl-node:24 -f apps/api/Dockerfile -t registry.local/wl-api:latest .
# 2026-12-31：runtime 阶段改用非 root 用户 wl（uid/gid 10001）运行，见 L5L6 安全加固文档 2.5 节。
ARG NODE_IMAGE=node:24-alpine

FROM ${NODE_IMAGE} AS build
WORKDIR /app
RUN apk add --no-cache openssl libc6-compat
# 先拷 workspace 清单 + prisma schema：npm ci 的 postinstall 会执行 prisma generate
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/sdk/package.json packages/sdk/package.json
COPY apps/api/prisma apps/api/prisma
RUN npm ci
COPY tsconfig.base.json tsconfig.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npx prisma generate --schema apps/api/prisma/schema.prisma \
 && npx tsc -b apps/api \
 && mkdir -p apps/api/node_modules

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=prod
# curl 供 healthcheck；bash + postgresql-client 供 entrypoint 跑 L2/L3 SQL；openssl/libc6-compat 供 Prisma 引擎
RUN apk add --no-cache openssl libc6-compat bash postgresql-client curl
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/prisma ./apps/api/prisma
# 工时导入模板 v1（GET /v1/timesheet/imports/template 下发；由 npm run template:gen 生成并入版本库）
COPY --from=build /app/apps/api/resources ./apps/api/resources
COPY infra/pg/init ./infra/pg/init
COPY infra/api-entrypoint.sh ./infra/api-entrypoint.sh
# 非 root 运行：显式创建固定 uid/gid 的 wl 用户（wl-node:24 基础镜像不含 node 用户）；
# 应用代码保持 root 所有、对 wl 只读，仅 HOME 可写（Prisma CLI 可能需要写缓存）。
RUN chmod +x infra/api-entrypoint.sh \
 && addgroup -S -g 10001 wl \
 && adduser -S -D -H -u 10001 -G wl -h /home/wl wl \
 && mkdir -p /home/wl \
 && chown wl:wl /home/wl
ENV HOME=/home/wl
USER wl
EXPOSE 3000
ENTRYPOINT ["bash", "infra/api-entrypoint.sh"]
