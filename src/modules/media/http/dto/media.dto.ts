import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MEDIA_CATEGORIES } from '../../ports/media.repository.js';
import type { MediaCategory } from '../../ports/media.repository.js';

export class UploadMediaDto {
  @IsIn(MEDIA_CATEGORIES)
  category!: MediaCategory;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  roomLabel?: string;
}

export class UpdateMediaDto {
  @IsOptional()
  @IsIn(MEDIA_CATEGORIES)
  category?: MediaCategory;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  roomLabel?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  @Type(() => Number)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  isCover?: boolean;
}
