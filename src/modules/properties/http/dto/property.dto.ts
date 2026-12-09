import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  AREA_UNITS,
  FURNISHED_STATUSES,
  PROPERTY_TYPES,
} from '../../domain/property.model.js';
import type {
  AreaUnit,
  FurnishedStatus,
  PropertyType,
} from '../../domain/property.model.js';
import { PROPERTY_STATUSES } from '../../domain/property-status.js';
import type { PropertyStatus } from '../../domain/property-status.js';

/** Up to 12 whole digits and up to 2 decimal places. Sent as a string so no precision is lost. */
const MONEY = /^\d{1,12}(\.\d{1,2})?$/;
const AREA = /^\d{1,8}(\.\d{1,2})?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class CreatePropertyDto {
  @IsString()
  @Length(3, 150)
  name!: string;

  @IsIn(PROPERTY_TYPES)
  propertyType!: PropertyType;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @IsString()
  @Length(3, 200)
  addressLine1!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  addressLine2?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  locality?: string | null;

  @IsUUID('loose')
  cityId!: string;

  @IsString()
  @Length(3, 20)
  postalCode!: string;

  @IsOptional()
  @Type(() => Number)
  @Min(-90)
  @Max(90)
  latitude?: number | null;

  @IsOptional()
  @Type(() => Number)
  @Min(-180)
  @Max(180)
  longitude?: number | null;

  @IsInt()
  @Min(0)
  @Max(50)
  @Type(() => Number)
  bedrooms!: number;

  @IsInt()
  @Min(0)
  @Max(50)
  @Type(() => Number)
  bathrooms!: number;

  @Matches(AREA)
  areaValue!: string;

  @IsIn(AREA_UNITS)
  areaUnit!: AreaUnit;

  @IsIn(FURNISHED_STATUSES)
  furnishedStatus!: FurnishedStatus;

  @Matches(MONEY)
  rentAmount!: string;

  @Matches(MONEY)
  securityDeposit!: string;

  @Matches(/^[A-Z]{3}$/)
  currency!: string;

  @Matches(ISO_DATE)
  availableFrom!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  @Type(() => Number)
  inspectionIntervalMonths?: number | null;
}

/** Every field is optional. `version` is the version the client last read. */
export class UpdatePropertyDto {
  @IsInt()
  @Min(1)
  @Type(() => Number)
  version!: number;

  @IsOptional()
  @IsString()
  @Length(3, 150)
  name?: string;

  @IsOptional()
  @IsIn(PROPERTY_TYPES)
  propertyType?: PropertyType;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @IsOptional()
  @IsString()
  @Length(3, 200)
  addressLine1?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  addressLine2?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  locality?: string | null;

  @IsOptional()
  @IsUUID('loose')
  cityId?: string;

  @IsOptional()
  @IsString()
  @Length(3, 20)
  postalCode?: string;

  @IsOptional()
  @Type(() => Number)
  @Min(-90)
  @Max(90)
  latitude?: number | null;

  @IsOptional()
  @Type(() => Number)
  @Min(-180)
  @Max(180)
  longitude?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(50)
  @Type(() => Number)
  bedrooms?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(50)
  @Type(() => Number)
  bathrooms?: number;

  @IsOptional()
  @Matches(AREA)
  areaValue?: string;

  @IsOptional()
  @IsIn(AREA_UNITS)
  areaUnit?: AreaUnit;

  @IsOptional()
  @IsIn(FURNISHED_STATUSES)
  furnishedStatus?: FurnishedStatus;

  @IsOptional()
  @Matches(MONEY)
  rentAmount?: string;

  @IsOptional()
  @Matches(MONEY)
  securityDeposit?: string;

  @IsOptional()
  @Matches(/^[A-Z]{3}$/)
  currency?: string;

  @IsOptional()
  @Matches(ISO_DATE)
  availableFrom?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  @Type(() => Number)
  inspectionIntervalMonths?: number | null;
}

/** Body for every status action and delete. Carries the version the client last read. */
export class VersionDto {
  @IsInt()
  @Min(1)
  @Type(() => Number)
  version!: number;
}

export class DeactivateDto extends VersionDto {
  @IsString()
  @Length(5, 500)
  reason!: string;
}

export class ListPropertiesQuery {
  @IsOptional()
  @IsIn(PROPERTY_STATUSES)
  status?: PropertyStatus;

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
