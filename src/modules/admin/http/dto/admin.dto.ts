import { Transform, Type } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { AUTH_POLICY } from '../../../auth/auth.constants.js';
import { MaxBytes } from '../../../../common/validation/max-bytes.decorator.js';
import { ROLES } from '../../../../common/auth/roles.js';
import type { Role } from '../../../../common/auth/roles.js';
import { ACCOUNT_STATUSES } from '../../ports/admin.repository.js';
import type { ManagedStatus } from '../../ports/admin.repository.js';
import { INVITABLE_ROLES } from '../../services/admin.service.js';

const lowercased = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;
const trimmed = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class ListUsersQuery {
  @IsOptional()
  @IsIn(ROLES)
  role?: Role;

  @IsOptional()
  @IsIn(['ACTIVE', 'DISABLED', 'LOCKED', 'PENDING_VERIFICATION'])
  status?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit: number = 25;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Type(() => Number)
  offset: number = 0;
}

export class GrantRoleDto {
  @IsIn(ROLES)
  roleCode!: Role;
}

export class SetStatusDto {
  @IsIn(ACCOUNT_STATUSES)
  status!: ManagedStatus;
}

export class InviteDto {
  @Transform(lowercased)
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsIn(INVITABLE_ROLES)
  roleCode!: (typeof INVITABLE_ROLES)[number];
}

export class AcceptInvitationDto {
  @Transform(trimmed)
  @IsString()
  @Length(1, 200)
  fullName!: string;

  @IsString()
  @MinLength(AUTH_POLICY.passwordMinLength)
  @MaxBytes(AUTH_POLICY.passwordMaxBytes)
  password!: string;
}
