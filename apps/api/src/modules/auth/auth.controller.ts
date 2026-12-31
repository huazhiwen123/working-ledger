// apps/api/src/modules/auth/auth.controller.ts —— 控制器每个方法 ≤3 行（P4）
import { Body, Controller, Get, Inject, Post } from "@nestjs/common";
import { ok } from "@wl/shared";
import { AuthService } from "./auth.service.js";
import { CreateSessionDto } from "./dto/session.dto.js";

@Controller("v1/auth")
export class AuthController {
  constructor(@Inject(AuthService) private readonly service: AuthService) {}

  @Post("session")
  async createSession(@Body() body: unknown) {
    return ok(await this.service.createSession(CreateSessionDto.parse(body)));
  }

  @Get("me")
  me() {
    return ok(this.service.me());
  }
}
