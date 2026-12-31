// apps/api/src/common/prisma.service.ts —— 代码 5-4（人工逐行复核 #4）
import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import { Prisma, PrismaClient } from "@prisma/client";
import { currentContext } from "./tenant-context.js";

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  /**
   * 一切业务读写都必须经由此方法：
   * 1) 开事务；2) 在事务内注入 app.tenant_id / app.user_id
   *    （第三参数 true = 事务级，防止连接池串租户）；
   * 3) 只向回调传入带类型的 tx，禁止在回调外使用 this。
   */
  async withTenant<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const { tenantId, userId } = currentContext();
    return this.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<Array<{ a: string; b: string }>>`
          SELECT set_config('app.tenant_id', ${tenantId}, true) AS a,
                 set_config('app.user_id', ${userId}, true) AS b`;
        const first = rows[0];
        if (rows.length !== 1 || !first || first.a !== tenantId || first.b !== userId) {
          throw new Error("RLS_CONTEXT_INJECTION_FAILED");
        }
        return fn(tx);
      },
      {
        timeout: 15_000,
        maxWait: 5_000,
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
