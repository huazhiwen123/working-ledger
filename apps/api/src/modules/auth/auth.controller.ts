// apps/api/src/modules/auth/auth.controller.ts —— 控制器每个方法 ≤3 行（P4）
import { Body, Controller, Get, HttpCode, Inject, Post, Res } from "@nestjs/common";
import { ok } from "@wl/shared";
import { cookieSecure, writeClearCookies, writeSessionCookies, type CookieWriter } from "../../common/session-cookie.js";
import { AuthService } from "./auth.service.js";
import { CreateSessionDto, WechatLoginDto } from "./dto/session.dto.js";

@Controller("v1/auth")
export class AuthController {
  constructor(@Inject(AuthService) private readonly service: AuthService) {}

  @Post("session")
  @HttpCode(200)
  async createSession(@Body() body: unknown, @Res({ passthrough: true }) res: CookieWriter) {
    const session = await this.service.createSession(CreateSessionDto.parse(body));
    writeSessionCookies(res, session, cookieSecure());
    return ok(session);
  }

  @Post("wechat")
  @HttpCode(200)
  async loginByWechat(@Body() body: unknown, @Res({ passthrough: true }) res: CookieWriter) {
    const session = await this.service.loginByWechat(WechatLoginDto.parse(body));
    writeSessionCookies(res, session, cookieSecure());
    return ok(session);
  }

  @Post("logout")
  @HttpCode(200)
  async logout(@Res({ passthrough: true }) res: CookieWriter) {
    const result = await this.service.logout();
    writeClearCookies(res, cookieSecure());
    return ok(result);
  }

  @Get("me")
  async me() {
    return ok({ ...this.service.me(), supplierBinding: await this.service.supplierBinding() });
  }
}
