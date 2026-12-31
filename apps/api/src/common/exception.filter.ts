// apps/api/src/common/exception.filter.ts —— 统一错误信封：只外泄 code 与受控 detail，不外泄堆栈与 PII
import { Catch, HttpException, Injectable, Logger } from "@nestjs/common";
import type { ArgumentsHost, ExceptionFilter } from "@nestjs/common";
import { AppError } from "@wl/shared";
import { ZodError } from "zod";

interface ErrorEnvelope {
  ok: false;
  code: string;
  detail?: Record<string, unknown>;
}

interface HttpResponseLike {
  status(code: number): { json(body: ErrorEnvelope): void };
}

interface MappedError {
  status: number;
  code: string;
  detail?: Record<string, unknown>;
}

/** multer 超出 fileSize 抛 413；接口契约统一为 422 VALIDATION_FAILED + FILE_TOO_LARGE。 */
const FILE_TOO_LARGE_DETAIL: Record<string, unknown> = {
  reason: "FILE_TOO_LARGE",
  message: "文件超过 5MB 上限",
};

function zodDetail(error: ZodError): Record<string, unknown> {
  const first = error.issues[0];
  return {
    field: first === undefined ? "" : first.path.map((p) => String(p)).join("."),
    message: first?.message ?? "参数校验失败",
  };
}

/** 映射规则见 docs/端口接口清单.md 表 7-1（AppError 自带 httpStatus）；detail 只来自受控业务错误。 */
function toHttpError(exception: unknown): MappedError {
  if (exception instanceof AppError) {
    return exception.detail === undefined
      ? { status: exception.httpStatus, code: exception.code }
      : { status: exception.httpStatus, code: exception.code, detail: exception.detail };
  }
  if (exception instanceof ZodError) {
    return { status: 422, code: "VALIDATION_FAILED", detail: zodDetail(exception) };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    if (status === 413) return { status: 422, code: "VALIDATION_FAILED", detail: FILE_TOO_LARGE_DETAIL };
    return { status, code: "VALIDATION_FAILED" };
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
    const body: ErrorEnvelope =
      mapped.detail === undefined
        ? { ok: false, code: mapped.code }
        : { ok: false, code: mapped.code, detail: mapped.detail };
    res.status(mapped.status).json(body);
  }
}
