import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import type {
  Actor,
  AuthenticatedRequest,
} from '../../../common/auth/actor.js';
import { Roles } from '../../../common/auth/decorators.js';
import type { Role } from '../../../common/auth/roles.js';
import { AppError } from '../../../common/errors/app-error.js';
import { RolesGuard } from './roles.guard.js';

class AdminOnly {
  @Roles('ADMIN')
  handler() {
    return 'ok';
  }
}

class Open {
  handler() {
    return 'ok';
  }
}

function contextFor(
  target: object,
  method: string,
  actor?: Actor,
): ExecutionContext {
  const request = { actor } as AuthenticatedRequest;
  return {
    getHandler: () => (target as Record<string, () => unknown>)[method],
    getClass: () => target.constructor,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function actorWith(roles: Role[]): Actor {
  return { userId: 'user-1', roles, tokenVersion: 0, sessionId: 'session-1' };
}

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());

  it('lets an administrator through a route restricted to administrators', () => {
    expect(
      guard.canActivate(
        contextFor(new AdminOnly(), 'handler', actorWith(['ADMIN'])),
      ),
    ).toBe(true);
  });

  it('refuses an owner on a route restricted to administrators with ROLE_NOT_ALLOWED', () => {
    const attempt = () =>
      guard.canActivate(
        contextFor(new AdminOnly(), 'handler', actorWith(['OWNER'])),
      );
    expect(attempt).toThrow(AppError);
    try {
      attempt();
    } catch (error) {
      expect((error as AppError).status).toBe(403);
      expect((error as AppError).code).toBe('ROLE_NOT_ALLOWED');
    }
  });

  it('accepts a user who holds several roles when one of them is allowed', () => {
    const multi = actorWith(['OWNER', 'ADMIN']);
    expect(
      guard.canActivate(contextFor(new AdminOnly(), 'handler', multi)),
    ).toBe(true);
  });

  it('leaves routes without role metadata open to any authenticated caller', () => {
    expect(
      guard.canActivate(
        contextFor(new Open(), 'handler', actorWith(['TENANT'])),
      ),
    ).toBe(true);
  });

  it('answers AUTH_REQUIRED when the route is restricted but no actor was established', () => {
    try {
      guard.canActivate(contextFor(new AdminOnly(), 'handler'));
      throw new Error('expected the guard to refuse');
    } catch (error) {
      expect((error as AppError).status).toBe(401);
      expect((error as AppError).code).toBe('AUTH_REQUIRED');
    }
  });
});
