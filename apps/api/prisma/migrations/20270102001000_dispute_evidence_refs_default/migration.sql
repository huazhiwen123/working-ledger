-- W6 步骤 2 修正：dispute.evidence_refs（TEXT[]）未设数据库默认值，
-- 步骤 2 的同事务原生 INSERT 未显式给值时为 NULL，导致读取映射失败。
-- 设默认空数组并回填历史 NULL 行；与 schema.prisma 的 @default([]) 对齐。
ALTER TABLE "dispute" ALTER COLUMN "evidence_refs" SET DEFAULT '{}';
UPDATE "dispute" SET "evidence_refs" = '{}' WHERE "evidence_refs" IS NULL;
