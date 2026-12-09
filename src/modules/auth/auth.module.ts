import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AUTH_REPOSITORY, MAILER } from './auth.constants.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { RolesGuard } from './guards/roles.guard.js';
import { PgAuthRepository } from './infrastructure/pg-auth.repository.js';
import { LogMailer } from './infrastructure/log-mailer.js';
import { AuthController } from './http/auth.controller.js';
import { MeController } from './http/me.controller.js';
import { AuthService } from './services/auth.service.js';
import { PasswordService } from './services/password.service.js';
import { TokenService } from './services/token.service.js';

/** Default request budget per client IP. Authentication routes set tighter limits per route. */
export const THROTTLER_OPTIONS = {
  throttlers: [{ name: 'default', ttl: 60_000, limit: 300 }],
};

@Module({
  imports: [JwtModule.register({}), ThrottlerModule.forRoot(THROTTLER_OPTIONS)],
  controllers: [AuthController, MeController],
  providers: [
    // Guards run in this order for every route: rate limit, then authentication, then roles.
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: AUTH_REPOSITORY, useClass: PgAuthRepository },
    { provide: MAILER, useClass: LogMailer },
    PasswordService,
    TokenService,
    AuthService,
  ],
  exports: [TokenService, AuthService, PasswordService, MAILER],
})
export class AuthModule {}
