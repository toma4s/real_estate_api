import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedRequest } from '../../../common/auth/actor.js';
import { IS_PUBLIC_KEY } from '../../../common/auth/decorators.js';
import { AppError } from '../../../common/errors/app-error.js';
import { AUTH_REPOSITORY } from '../auth.constants.js';
import type { AuthRepository } from '../ports/auth.repository.js';
import type { AccessTokenClaims } from '../services/token.service.js';
import { TokenService } from '../services/token.service.js';

/**
 * Global guard. Every route needs a valid access token unless marked @Public().
 * The token proves who signed it, and the database proves the account is still active
 * and that its token version has not been revoked.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    @Inject(AUTH_REPOSITORY) private readonly repository: AuthRepository,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = extractBearerToken(request.headers.authorization);
    if (!token) throw authRequired();

    let claims: AccessTokenClaims;
    try {
      claims = await this.tokens.verifyAccessToken(token);
    } catch (error) {
      if (error instanceof Error && error.name === 'TokenExpiredError') {
        throw new AppError(
          401,
          'AUTH_TOKEN_EXPIRED',
          'The access token has expired. Refresh the session.',
        );
      }
      throw authRequired();
    }

    const user = await this.repository.findUserById(claims.userId);
    if (
      !user ||
      user.status !== 'ACTIVE' ||
      user.tokenVersion !== claims.tokenVersion
    ) {
      throw authRequired();
    }

    request.actor = {
      userId: user.id,
      roles: user.roles,
      tokenVersion: user.tokenVersion,
      sessionId: claims.sessionId,
    };
    return true;
  }
}

export function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(header);
  return match ? match[1] : null;
}

function authRequired(): AppError {
  return new AppError(401, 'AUTH_REQUIRED', 'Sign in to continue.');
}
