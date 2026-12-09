import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Min,
} from 'class-validator';
import {
  CONDITIONS,
  INSPECTION_AREAS,
  SCHEDULABLE_TYPES,
} from '../../domain/inspection-rules.js';
import type {
  Condition,
  InspectionArea,
  SchedulableType,
} from '../../domain/inspection-rules.js';

export class ScheduleInspectionDto {
  @IsIn(SCHEDULABLE_TYPES)
  type!: SchedulableType;

  @IsDateString()
  scheduledFor!: string;
}

export class VersionDto {
  @IsInt()
  @Min(1)
  @Type(() => Number)
  version!: number;
}

export class CancelInspectionDto extends VersionDto {
  @IsString()
  @Length(5, 500)
  reason!: string;
}

export class RateAreaDto {
  @IsIn(CONDITIONS)
  condition!: Condition;

  @IsOptional()
  @IsString()
  @Length(0, 1000)
  notes?: string;
}

export class AmendDto {
  @IsIn(INSPECTION_AREAS)
  area!: InspectionArea;

  @IsIn(CONDITIONS)
  condition!: Condition;

  @IsOptional()
  @IsString()
  @Length(0, 1000)
  notes?: string;

  @IsString()
  @Length(5, 500)
  reason!: string;
}

export class UploadPhotoDto {
  /** Optional. The area itself comes from the URL. */
  @IsOptional()
  @IsString()
  @Length(0, 60)
  caption?: string;
}
