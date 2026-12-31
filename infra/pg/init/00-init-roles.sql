-- infra/pg/init/00-init-roles.sql
-- pg 容器首启由 docker-entrypoint-initdb.d 执行：把 .env.prod 注入的角色口令转成 psql 变量，
-- 再执行 01-roles.sql（01 本身不硬编码口令，须用 -v 传 migrator_password/business_password/readonly_password）。
-- 建角色前先以超级用户建 pgcrypto 扩展（02-rls / 03-triggers 里 IF NOT EXISTS 即直接跳过，
-- 否则 app_migrator 没有 CREATE ON DATABASE 权限，CREATE EXTENSION 会被拒绝）
CREATE EXTENSION IF NOT EXISTS pgcrypto;

\getenv migrator_password PG_MIGRATOR_PASSWORD
\getenv business_password PG_BUSINESS_PASSWORD
\getenv readonly_password PG_READONLY_PASSWORD
\i /opt/wl/01-roles.sql
