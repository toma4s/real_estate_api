import { Inject, Injectable } from '@nestjs/common';
import type { Actor } from '../../../common/auth/actor.js';
import type { Role } from '../../../common/auth/roles.js';
import { AppError } from '../../../common/errors/app-error.js';
import { translateDatabaseError } from '../../../common/errors/database-errors.js';
import { appConfig } from '../../../config/app.config.js';
import type { AppConfigType } from '../../../config/app.config.js';
import { MAILER } from '../../auth/auth.constants.js';
import type { Mailer } from '../../auth/ports/mailer.port.js';
import { PasswordService } from '../../auth/services/password.service.js';
import { TokenService } from '../../auth/services/token.service.js';
import { ADMIN_REPOSITORY } from '../ports/admin.repository.js';
import type {
  AdminRepository,
  ManagedStatus,
  ManagedUser,
} from '../ports/admin.repository.js';

/** Roles an administrator may invite people into. Owners and tenants register themselves. */
export const INVITABLE_ROLES = [
  'AGENT',
  'ADMIN',
  'VENDOR',
] as const satisfies readonly Role[];
export const INVITATION_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * User management for administrators (PRD Module 1, US-007 and US-011). Every change is
 * checked here, so the rules hold for any caller of this service.
 */
@Injectable()
export class AdminService {
  constructor(
    @Inject(ADMIN_REPOSITORY) private readonly repo: AdminRepository,
    @Inject(MAILER) private readonly mailer: Mailer,
    private readonly tokens: TokenService,
    private readonly passwords: PasswordService,
    @Inject(appConfig.KEY) private readonly config: AppConfigType,
  ) {}

  listOrganizations(): Promise<{ id: string; name: string }[]> {
    return this.repo.listOrganizations();
  }

  listUsers(filter: {
    role?: Role;
    status?: string;
    limit: number;
    offset: number;
  }): Promise<ManagedUser[]> {
    return this.repo.listUsers(filter);
  }

  async grantRole(actor: Actor, userId: string, roleCode: Role): Promise<void> {
    await this.requireUser(userId);
    const granted = await this.repo.grantRole(userId, roleCode, actor.userId);
    if (!granted) {
      throw new AppError(
        409,
        'ALREADY_EXISTS',
        'The user already has this role.',
      );
    }
  }

  async revokeRole(
    actor: Actor,
    userId: string,
    roleCode: Role,
  ): Promise<void> {
    const target = await this.requireUser(userId);
    if (roleCode === 'ADMIN') {
      await this.guardAdminRemoval(actor, target, 'REMOVE');
    }
    const revoked = await this.repo.revokeRole(userId, roleCode, actor.userId);
    if (!revoked) {
      throw new AppError(
        404,
        'ROLE_NOT_FOUND',
        'The user does not hold this role.',
      );
    }
  }

  async setStatus(
    actor: Actor,
    userId: string,
    status: ManagedStatus,
  ): Promise<void> {
    const target = await this.requireUser(userId);
    if (status === 'DISABLED') {
      await this.guardAdminRemoval(actor, target, 'DISABLE');
    }
    const updated = await this.repo.setStatus(userId, status);
    if (!updated)
      throw new AppError(404, 'USER_NOT_FOUND', 'The user does not exist.');
  }

  async invite(
    actor: Actor,
    email: string,
    roleCode: (typeof INVITABLE_ROLES)[number],
  ): Promise<{ invitationId: string; expiresAt: string }> {
    if (await this.repo.emailInUse(email)) {
      throw new AppError(
        409,
        'ALREADY_EXISTS',
        'An account already uses this email address.',
      );
    }
    const token = this.tokens.createOpaqueToken();
    const expiresAt = new Date(Date.now() + INVITATION_DAYS * DAY_MS);
    const invitationId = await this.repo
      .createInvitation({
        email,
        roleCode,
        tokenHash: token.hash,
        expiresAt,
        invitedByUserId: actor.userId,
      })
      .catch((error: unknown) => {
        throw translateDatabaseError(error);
      });
    await this.mailer.sendInvitation({
      to: email,
      recipientName: email,
      link: `${this.config.frontendUrl}/accept-invitation?token=${encodeURIComponent(token.raw)}`,
    });
    return { invitationId, expiresAt: expiresAt.toISOString() };
  }

  /** The invited person sets their name and password. The link works once. */
  async acceptInvitation(
    rawToken: string,
    fullName: string,
    password: string,
  ): Promise<void> {
    const invitation = await this.repo.findInvitationByHash(
      this.tokens.hashOpaqueToken(rawToken),
    );
    if (
      !invitation ||
      invitation.acceptedAt !== null ||
      invitation.revokedAt !== null ||
      invitation.expiresAt.getTime() <= Date.now()
    ) {
      throw invalidInvitation();
    }
    const passwordHash = await this.passwords.hash(password);
    const userId = await this.repo
      .acceptInvitation({
        invitationId: invitation.id,
        email: invitation.email,
        roleCode: invitation.roleCode,
        fullName,
        passwordHash,
      })
      .catch((error: unknown) => {
        throw translateDatabaseError(error);
      });
    if (!userId) throw invalidInvitation();
  }

  private async requireUser(userId: string): Promise<ManagedUser> {
    const user = await this.repo.findUser(userId);
    if (!user)
      throw new AppError(404, 'USER_NOT_FOUND', 'The user does not exist.');
    return user;
  }

  /** Administrators cannot remove or disable themselves, and the last active administrator cannot be removed. */
  private async guardAdminRemoval(
    actor: Actor,
    target: ManagedUser,
    action: 'REMOVE' | 'DISABLE',
  ): Promise<void> {
    if (!target.roles.includes('ADMIN')) return;
    if (target.id === actor.userId) {
      throw new AppError(
        409,
        'SELF_ACTION_NOT_ALLOWED',
        'You cannot remove your own administrator access or disable your account.',
      );
    }
    if ((await this.repo.countActiveAdmins()) <= 1) {
      throw new AppError(
        409,
        'LAST_ADMIN',
        action === 'REMOVE'
          ? 'The last active administrator cannot lose the role.'
          : 'The last active administrator cannot be disabled.',
      );
    }
  }
}

function invalidInvitation(): AppError {
  return new AppError(
    422,
    'TOKEN_INVALID',
    'This invitation is invalid, already used, or expired.',
  );
}
