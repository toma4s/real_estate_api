import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CURRENCY_PATTERN,
  DECISIONS,
  EMPLOYMENT_TYPES,
  MAX_REFERENCES,
  MONEY_PATTERN,
  PHONE_PATTERN,
  RECOMMENDATIONS,
  APPLICATION_STATUSES,
} from '../../domain/application-rules.js';
import type {
  ApplicationStatus,
  Decision,
  EmploymentType,
  Recommendation,
} from '../../domain/application-rules.js';

export class CreateApplicationDto {
  @IsUUID()
  propertyId!: string;
}

export class VersionDto {
  @IsInt()
  @Min(1)
  @Type(() => Number)
  version!: number;
}

/**
 * The tenant's details. The form sends every field each time. A field left empty is cleared,
 * so the stored draft always matches what the tenant can see on screen.
 */
export class UpdateDetailsDto extends VersionDto {
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  desiredMoveIn?: string | null;

  @IsOptional()
  @Matches(MONEY_PATTERN)
  monthlyIncome?: string | null;

  @IsOptional()
  @Matches(CURRENCY_PATTERN)
  incomeCurrency?: string | null;

  @IsOptional()
  @IsIn(EMPLOYMENT_TYPES)
  employmentType?: EmploymentType | null;

  @IsOptional()
  @IsString()
  @Length(0, 150)
  employerName?: string | null;
}

export class ReferenceDto {
  @IsString()
  @Length(2, 120)
  fullName!: string;

  @IsString()
  @Length(2, 60)
  relationship!: string;

  @IsOptional()
  @Matches(PHONE_PATTERN)
  phone?: string | null;

  @IsOptional()
  @IsEmail()
  @Length(0, 254)
  email?: string | null;
}

export class ReplaceReferencesDto extends VersionDto {
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_REFERENCES)
  @ValidateNested({ each: true })
  @Type(() => ReferenceDto)
  items!: ReferenceDto[];
}

export class ReviewDto extends VersionDto {
  @IsIn(RECOMMENDATIONS)
  recommendation!: Recommendation;

  @IsOptional()
  @IsString()
  @Length(0, 2000)
  notes?: string | null;
}

export class DecisionDto extends VersionDto {
  @IsIn(DECISIONS)
  decision!: Decision;

  @IsOptional()
  @IsString()
  @Length(0, 1000)
  reason?: string | null;
}

export class ListApplicationsQuery {
  @IsOptional()
  @IsIn(APPLICATION_STATUSES)
  status?: ApplicationStatus;

  @IsOptional()
  @IsUUID()
  propertyId?: string;
}
