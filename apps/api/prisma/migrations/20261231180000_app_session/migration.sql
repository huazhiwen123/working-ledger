-- L6 会话持久化：app_session（W2/W6）
-- RLS 策略与表权限在 infra/pg/init/02-rls.sql（ENABLE+FORCE RLS + deny-all + REVOKE）；
-- 读写只经 infra/pg/init/06-session.sql 的 SECURITY DEFINER 函数。

-- CreateTable
CREATE TABLE "app_session" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "revoked" BOOLEAN NOT NULL DEFAULT false,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_session_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "app_session_user_id_idx" ON "app_session"("user_id");

-- CreateIndex
CREATE INDEX "app_session_expires_at_idx" ON "app_session"("expires_at");
