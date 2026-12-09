import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { AUTH_POLICY } from '../../auth.constants.js';
import { MaxBytes } from '../../../../common/validation/max-bytes.decorator.js';
import {
  SELF_SERVICE_ROLES,
  type SelfServiceRole,
} from '../../../../common/auth/roles.js';

const trimmed = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;
const lowercased = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]+$/;
const E164_PATTERN = /^\+[1-9][0-9]{7,14}$/;

export class RegisterDto {
  @Transform(lowercased)
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(AUTH_POLICY.passwordMinLength)
  @MaxBytes(AUTH_POLICY.passwordMaxBytes)
  password!: string;

  @Transform(trimmed)
  @IsString()
  @Length(1, 200)
  fullName!: string;

  @IsOptional()
  @Transform(trimmed)
  @Matches(E164_PATTERN, {
    message: 'phone must be in E.164 format, for example +919812345678',
  })
  phone?: string;

  @IsIn(SELF_SERVICE_ROLES, { message: 'role must be OWNER or TENANT' })
  role!: SelfServiceRole;
}

export class LoginDto {
  @Transform(lowercased)
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxBytes(AUTH_POLICY.passwordMaxBytes)
  password!: string;
}

export class VerifyEmailDto {
  @IsString()
  @Length(32, 128)
  @Matches(TOKEN_PATTERN)
  token!: string;
}

export class PasswordResetRequestDto {
  @Transform(lowercased)
  @IsEmail()
  @MaxLength(254)
  email!: string;
}

export class PasswordResetConfirmDto {
  @IsString()
  @Length(32, 128)
  @Matches(TOKEN_PATTERN)
  token!: string;

  @IsString()
  @MinLength(AUTH_POLICY.passwordMinLength)
  @MaxBytes(AUTH_POLICY.passwordMaxBytes)
  newPassword!: string;
}
