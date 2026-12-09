import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedRequest } from '../../../common/auth/actor.js';
import { ROLES_KEY } from '../../../common/auth/decorators.js';
import type { Role } from '../../../common/auth/roles.js';
import { AppError } from '../../../common/errors/app-error.js';

/**
 * Role-based access control. Runs after JwtAuthGuard, so the actor and its roles are
 * already loaded from the database. A route with no @Roles() metadata is open to any
 * authenticated caller. Ownership and assignment checks happen in the use case.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Role[] | undefined>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required || required.length === 0) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.actor) {
      throw new AppError(401, 'AUTH_REQUIRED', 'Sign in to continue.');
    }
    const allowed = request.actor.roles.some((role) => required.includes(role));
    if (!allowed) {
      throw new AppError(
        403,
        'ROLE_NOT_ALLOWED',
        'Your role cannot perform this action.',
      );
    }
    return true;
  }
}
