// apps/api/src/common/exception.filter.ts —— 统一错误信封：只外泄 code，不外泄堆栈与 PII
import { Catch, HttpException, Injectable, Logger } from "@nestjs/common";
import type { ArgumentsHost, ExceptionFilter } from "@nestjs/common";
import { AppError } from "@wl/shared";
import { ZodError } from "zod";

interface ErrorEnvelope {
  ok: false;
  code: string;
}

interface HttpResponseLike {
  status(code: number): { json(body: ErrorEnvelope): void };
}

/** 映射规则见 docs/端口接口清单.md 表 7-1（AppError 自带 httpStatus） */
function toHttpError(exception: unknown): { status: number; code: string } {
  if (exception instanceof AppError) {
    return { status: exception.httpStatus, code: exception.code };
  }
  if (exception instanceof ZodError) {
    return { status: 422, code: "VALIDATION_FAILED" };
  }
  if (exception instanceof HttpException) {
    return { status: exception.getStatus(), code: "VALIDATION_FAILED" };
  }
  return { status: 500, code: "INTERNAL_ERROR" };
}

@Injectable()
@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(AppExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<HttpResponseLike>();
    const mapped = toHttpError(exception);
    // 5xx 只记服务端日志（含 requestId 由上层日志组件补），响应体不外泄堆栈
    if (mapped.status >= 500) this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    res.status(mapped.status).json({ ok: false, code: mapped.code });
  }
}
