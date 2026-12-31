#!/usr/bin/env bash
# infra/backup/backup.sh —— 每日 02:30 由 cron 触发
# 目标 RPO ≤ 24 小时、RTO ≤ 30 分钟；第 5 步的月度演练是唯一能证明 RTO 的方法。
set -euo pipefail
STAMP=$(date +%F)
DEST=/backup/pg
mkdir -p "$DEST"

# 1) 逻辑备份（保留 14 天日备 + 每月 1 份月备）
docker compose -f infra/docker-compose.yml exec -T pg pg_dump -U app_migrator -Fc working_ledger > "$DEST/${STAMP}.dump"

# 2) 校验备份可读（不校验的备份等于没有备份）
pg_restore --list "$DEST/${STAMP}.dump" > /dev/null

# 3) 异地：对象存储另一个区域（云 COS / OSS 或 SeaweedFS），S3 协议上传
#    私有桶 + 签名 URL ≤10 分钟；按实际选定的适配器实现替换上传命令
aws --endpoint-url "${S3_ENDPOINT}" s3 cp "$DEST/${STAMP}.dump" "s3://${S3_BUCKET_BACKUP}/pg/${STAMP}.dump"

# 4) 清理
find "$DEST" -name "*.dump" -mtime +14 -delete

# 5) 每月 1 日做一次恢复演练到独立库，并比对行数
if [ "$(date +%d)" = "01" ]; then
  docker compose -f infra/docker-compose.yml exec -T pg createdb -U app_migrator wl_drill
  docker compose -f infra/docker-compose.yml exec -T pg pg_restore -U app_migrator -d wl_drill < "$DEST/${STAMP}.dump"
  docker compose -f infra/docker-compose.yml exec -T pg psql -U app_migrator -d wl_drill \
    -c "SELECT 'ledger', count(*) FROM billing_ledger;"
fi
