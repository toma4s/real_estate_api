import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppError, FieldProblem } from '../errors/app-error.js';

interface ProblemBody {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  instance: string;
  traceId: string;
  errors: FieldProblem[];
}

const STATUS_CODES: Record<number, string> = {
  [HttpStatus.BAD_REQUEST]: 'VALIDATION_FAILED',
  [HttpStatus.UNAUTHORIZED]: 'AUTH_REQUIRED',
  [HttpStatus.FORBIDDEN]: 'ROLE_NOT_ALLOWED',
  [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
  [HttpStatus.CONFLICT]: 'ALREADY_EXISTS',
  [HttpStatus.PAYLOAD_TOO_LARGE]: 'PAYLOAD_TOO_LARGE',
  [HttpStatus.TOO_MANY_REQUESTS]: 'RATE_LIMITED',
};

/**
 * Converts every error into an RFC 9457 problem document. Internal details are
 * logged with the trace ID and never returned to the client.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ErrorHandler');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const traceId = String(response.getHeader('x-request-id') ?? '');

    let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let title = 'Internal server error';
    let detail: string | undefined;
    let errors: FieldProblem[] = [];

    if (exception instanceof AppError) {
      status = exception.status;
      code = exception.code;
      title = exception.message;
      errors = exception.errors;
      for (const [name, value] of Object.entries(exception.headers)) {
        response.setHeader(name, value);
      }
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      code = STATUS_CODES[status] ?? 'HTTP_ERROR';
      title = exception.message;
      const body = exception.getResponse();
      if (typeof body === 'string') detail = body;
    } else {
      this.logger.error(
        `Unhandled error (trace ${traceId}): ${exception instanceof Error ? exception.stack : String(exception)}`,
      );
    }

    if (status >= 500 && !(exception instanceof HttpException)) {
      title = 'Internal server error';
      detail = undefined;
    }

    const body: ProblemBody = {
      type: 'about:blank',
      title,
      status,
      code,
      instance: request.originalUrl,
      traceId,
      errors,
      ...(detail ? { detail } : {}),
    };

    response.status(status).type('application/problem+json').json(body);
  }
}
