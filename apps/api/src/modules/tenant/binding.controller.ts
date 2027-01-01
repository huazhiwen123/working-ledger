// apps/api/src/modules/tenant/binding.controller.ts —— 控制器每个方法 ≤3 行（P4）
import { Body, Controller, Delete, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { ok, PermCode } from "@wl/shared";
import { Perm } from "../../common/rbac.guard.js";
import { BindingService } from "./binding.service.js";
import { BindSupplierDto, SupplierIdParamDto, UnbindParamDto } from "./dto/binding.dto.js";

@Controller("v1/admin/suppliers")
export class BindingController {
  constructor(@Inject(BindingService) private readonly service: BindingService) {}

  @Post(":supplierId/bindings")
  @HttpCode(200)
  @Perm(PermCode.ADMIN_READ)
  async bind(@Param() param: unknown, @Body() body: unknown) {
    const { supplierId } = SupplierIdParamDto.parse(param);
    return ok(await this.service.bind(supplierId, BindSupplierDto.parse(body)));
  }

  @Delete(":supplierId/bindings/:userId")
  @Perm(PermCode.ADMIN_READ)
  async unbind(@Param() param: unknown) {
    const { supplierId, userId } = UnbindParamDto.parse(param);
    return ok(await this.service.unbind(supplierId, userId));
  }
}
