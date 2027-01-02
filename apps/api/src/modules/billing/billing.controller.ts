// apps/api/src/modules/billing/billing.controller.ts —— W7 订阅/价目/发票信息（P4：控制器方法极简）
// 权限：billing.read = factory_admin / operator；billing.write = 仅 factory_admin（ROLE_PERMS 现状，不新增权限码）。
// 台账登记、账单聚合（步骤 4）与支付回调（步骤 5）另行追加路由。
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query } from "@nestjs/common";
import { ok, PermCode } from "@wl/shared";
import { Perm } from "../../common/rbac.guard.js";
import { BillingService } from "./billing.service.js";
import {
  CreateSubscriptionDto,
  InvoiceProfilePutDto,
  SubscriptionIdParamDto,
  SubscriptionListQueryDto,
} from "./dto/billing.dto.js";

@Controller("v1/billing")
export class BillingController {
  constructor(@Inject(BillingService) private readonly service: BillingService) {}

  @Get("plans")
  @Perm(PermCode.BILLING_READ)
  plans() {
    return ok(this.service.listPlans());
  }

  @Post("subscriptions")
  @HttpCode(200)
  @Perm(PermCode.BILLING_WRITE)
  async create(@Body() body: unknown) {
    const dto = CreateSubscriptionDto.parse(body ?? {});
    return ok(await this.service.createSubscription(dto));
  }

  @Get("subscriptions")
  @Perm(PermCode.BILLING_READ)
  async list(@Query() query: unknown) {
    const q = SubscriptionListQueryDto.parse(query);
    return ok(await this.service.listSubscriptions(q));
  }

  @Post("subscriptions/:subscriptionId/cancel")
  @HttpCode(200)
  @Perm(PermCode.BILLING_WRITE)
  async cancel(@Param() param: unknown) {
    const { subscriptionId } = SubscriptionIdParamDto.parse(param);
    return ok(await this.service.cancelSubscription(subscriptionId));
  }

  @Post("subscriptions/:subscriptionId/pay-order")
  @HttpCode(200)
  @Perm(PermCode.BILLING_WRITE)
  async payOrder(@Param() param: unknown) {
    const { subscriptionId } = SubscriptionIdParamDto.parse(param);
    return ok(await this.service.createPayOrder(subscriptionId));
  }

  @Get("invoice-profile")
  @Perm(PermCode.BILLING_READ)
  async getInvoiceProfile() {
    return ok(await this.service.getInvoiceProfile());
  }

  @Put("invoice-profile")
  @Perm(PermCode.BILLING_WRITE)
  async putInvoiceProfile(@Body() body: unknown) {
    const dto = InvoiceProfilePutDto.parse(body ?? {});
    return ok(await this.service.putInvoiceProfile(dto));
  }
}
