import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { appConfig } from '../../../config/app.config.js';
import type { AppConfigType } from '../../../config/app.config.js';
import { Public } from '../../../common/auth/decorators.js';
import { REFRESH_COOKIE_NAME } from '../auth.constants.js';
import { AuthService } from '../services/auth.service.js';
import {
  LoginDto,
  PasswordResetConfirmDto,
  PasswordResetRequestDto,
  RegisterDto,
  VerifyEmailDto,
} from './dto/auth.dto.js';
import {
  assertSpaRequest,
  clearRefreshCookie,
  requestContext,
  setRefreshCookie,
  toSessionResponse,
} from './auth-http.js';

const MINUTE = 60_000;

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(appConfig.KEY) private readonly config: AppConfigType,
  ) {}

  @Public()
  @Post('register')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 5, ttl: MINUTE } })
  async register(
    @Body() dto: RegisterDto,
    @Req() request: Request,
  ): Promise<void> {
    await this.auth.register(
      {
        email: dto.email,
        password: dto.password,
        fullName: dto.fullName,
        phone: dto.phone ?? null,
        role: dto.role,
      },
      requestContext(request),
    );
  }

  @Public()
  @Post('verify-email')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 10, ttl: MINUTE } })
  async verifyEmail(@Body() dto: VerifyEmailDto): Promise<void> {
    await this.auth.verifyEmail(dto.token);
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: MINUTE } })
  async login(
    @Body() dto: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const session = await this.auth.login(
      dto.email,
      dto.password,
      requestContext(request),
    );
    setRefreshCookie(response, session, this.config.cookieSecure);
    return toSessionResponse(session);
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    assertSpaRequest(request, this.config.corsOrigins);
    const cookie = readRefreshCookie(request);
    const session = await this.auth.refresh(cookie, requestContext(request));
    setRefreshCookie(response, session, this.config.cookieSecure);
    return toSessionResponse(session);
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    assertSpaRequest(request, this.config.corsOrigins);
    await this.auth.logout(readRefreshCookie(request), requestContext(request));
    clearRefreshCookie(response, this.config.cookieSecure);
  }

  @Public()
  @Post('password-reset/request')
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 5, ttl: MINUTE } })
  async requestPasswordReset(
    @Body() dto: PasswordResetRequestDto,
    @Req() request: Request,
  ): Promise<void> {
    await this.auth.requestPasswordReset(dto.email, requestContext(request));
  }

  @Public()
  @Post('password-reset/confirm')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 10, ttl: MINUTE } })
  async confirmPasswordReset(
    @Body() dto: PasswordResetConfirmDto,
    @Req() request: Request,
  ): Promise<void> {
    await this.auth.confirmPasswordReset(
      dto.token,
      dto.newPassword,
      requestContext(request),
    );
  }
}

function readRefreshCookie(request: Request): string | undefined {
  const value = (request.cookies as Record<string, unknown> | undefined)?.[
    REFRESH_COOKIE_NAME
  ];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
