// apps/api/src/modules/timesheet/timesheet.repository.ts —— 只本模块 import（R3）
import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/prisma.service.js";
import type { TimesheetView } from "./dto/timesheet.dto.js";

@Injectable()
export class TimesheetRepository {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** 带租户条件的查询；withTenant 同事务注入 app.tenant_id 作第二道兜底。 */
  async findById(id: string, tenantId: string): Promise<TimesheetView | null> {
    return this.prisma.withTenant(async (tx) => {
      const row = await tx.timesheet_item.findFirst({
        where: { id, tenant_id: tenantId },
        select: { id: true, period: true, hours_half_step: true, amount_cents: true },
      });
      if (!row) return null;
      return {
        id: row.id,
        period: row.period,
        hoursHalfStep: row.hours_half_step,
        amountCents: row.amount_cents.toString(),
      };
    });
  }

  async updateHours(id: string, tenantId: string, hoursHalfStep: number): Promise<boolean> {
    return this.prisma.withTenant(async (tx) => {
      const res = await tx.timesheet_item.updateMany({
        where: { id, tenant_id: tenantId },
        data: { hours_half_step: hoursHalfStep },
      });
      return res.count === 1;
    });
  }
}
