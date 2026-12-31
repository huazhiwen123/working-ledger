-- infra/pg/init/01-roles.sql
-- 三个角色，权限只减不增；密码在部署时由 secrets 注入，禁止硬编码生产口令
CREATE ROLE app_migrator LOGIN PASSWORD :'migrator_password';   -- 只跑迁移，平时不用
CREATE ROLE app_business LOGIN PASSWORD :'business_password';   -- 业务连接，受 RLS 约束
CREATE ROLE app_readonly LOGIN PASSWORD :'readonly_password';   -- 报表与排障，只读

-- 库名不写死：生产是 working_ledger，CI 是 wl_test
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO app_business, app_readonly', current_database());
END $$;
GRANT USAGE ON SCHEMA public TO app_business, app_readonly;

-- 迁移角色只跑 DDL：PG15+ 已收回 PUBLIC 的 CREATE，须显式授予
GRANT CREATE ON SCHEMA public TO app_migrator;

-- 业务角色：普通 DML；序列与函数可用；不得有 DDL
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_business;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_business;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO app_readonly;

-- 关键：业务角色不得绕过 RLS
ALTER ROLE app_business NOBYPASSRLS;
ALTER ROLE app_readonly NOBYPASSRLS;

-- 审计表与净额台账只允许插入：此时表还没建（L0 在 L1 之前），
-- 统一在 03-triggers.sql 建表之后 REVOKE，此处不重复

-- 未来新建的表也自动纳入（否则会漏授权，部署时才炸）
-- 默认权限按"建表者"生效：postgres 与 app_migrator 两条都要覆盖
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_business;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO app_readonly;
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_business;
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public
  GRANT SELECT ON TABLES TO app_readonly;
