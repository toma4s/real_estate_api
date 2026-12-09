import {
  INestApplication,
  ValidationError,
  ValidationPipe,
} from '@nestjs/common';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import type { AppConfigType } from '../../config/app.config.js';
import { ProblemDetailsFilter } from '../filters/problem-details.filter.js';
import { AppError, FieldProblem } from '../errors/app-error.js';

export const API_PREFIX = 'api/v1';
const REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

/**
 * Applies the HTTP setup shared by the running server and the test harness, so that
 * tests exercise the same pipes, filters, and headers as production.
 */
export function configureApp(
  app: INestApplication,
  config: AppConfigType,
): void {
  app.setGlobalPrefix(API_PREFIX);

  const express = app.getHttpAdapter().getInstance() as {
    set(name: string, value: unknown): void;
  };
  // Behind a load balancer, client IPs come from X-Forwarded-For. Only the configured hops are trusted.
  express.set('trust proxy', config.trustProxyHops);

  app.use(helmet());
  app.use(cookieParser());
  app.use(requestIdMiddleware);

  app.enableCors({
    origin: config.corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Requested-With',
      'Idempotency-Key',
      'If-Match',
      'X-Request-Id',
    ],
    exposedHeaders: ['ETag', 'Retry-After', 'X-Request-Id'],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors: ValidationError[]) =>
        new AppError(
          400,
          'VALIDATION_FAILED',
          'The request is not valid.',
          flattenValidationErrors(errors),
        ),
    }),
  );

  app.useGlobalFilters(new ProblemDetailsFilter());
}

/** Reuses a well-formed inbound X-Request-Id, or creates one, and echoes it on the response. */
function requestIdMiddleware(
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  const inbound = request.get('x-request-id');
  const requestId =
    inbound && REQUEST_ID_PATTERN.test(inbound) ? inbound : randomUUID();
  response.setHeader('X-Request-Id', requestId);
  next();
}

export function flattenValidationErrors(
  errors: ValidationError[],
  parent = '',
): FieldProblem[] {
  const problems: FieldProblem[] = [];
  for (const error of errors) {
    const field = parent ? `${parent}.${error.property}` : error.property;
    if (error.constraints) {
      for (const message of Object.values(error.constraints)) {
        problems.push({ field, message });
      }
    }
    if (error.children?.length) {
      problems.push(...flattenValidationErrors(error.children, field));
    }
  }
  return problems;
}
