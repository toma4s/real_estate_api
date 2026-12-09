import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';
import { AGENT_AVAILABILITY } from '../../ports/agent.repository.js';
import type { AgentAvailability } from '../../ports/agent.repository.js';
import { PROPERTY_TYPES } from '../../../properties/domain/property.model.js';
import type { PropertyType } from '../../../properties/domain/property.model.js';

const SPECIALTY_MAX = PROPERTY_TYPES.length;

export class UpdateAgentDto {
  @IsOptional()
  @IsIn(AGENT_AVAILABILITY)
  availability?: AgentAvailability;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(500)
  @Type(() => Number)
  capacityProperties?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(500)
  @Type(() => Number)
  capacityTenants?: number;

  /** Only an administrator may change this. Agents may not move their own coverage. */
  @IsOptional()
  @IsUUID('loose')
  homeCityId?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SPECIALTY_MAX)
  @IsIn(PROPERTY_TYPES, { each: true })
  specialties?: PropertyType[];

  /** Version the client last read. Prevents overwriting a concurrent change. */
  @IsInt()
  @Min(1)
  @Type(() => Number)
  version!: number;
}

export class ProvisionAgentDto {
  @IsUUID('loose')
  organizationId!: string;

  @IsOptional()
  @IsUUID('loose')
  homeCityId?: string | null;

  @IsOptional()
  @IsIn(AGENT_AVAILABILITY)
  availability?: AgentAvailability;

  @IsInt()
  @Min(0)
  @Max(500)
  @Type(() => Number)
  capacityProperties!: number;

  @IsInt()
  @Min(0)
  @Max(500)
  @Type(() => Number)
  capacityTenants!: number;

  @IsArray()
  @ArrayMaxSize(SPECIALTY_MAX)
  @IsIn(PROPERTY_TYPES, { each: true })
  specialties!: PropertyType[];
}

export class ListAgentsQuery {
  @IsOptional()
  @IsIn(AGENT_AVAILABILITY)
  availability?: AgentAvailability;
}

export class AgentAssignmentsQuery {
  @IsOptional()
  @IsIn(['ACTIVE', 'ENDED', 'ALL'])
  status?: 'ACTIVE' | 'ENDED' | 'ALL';
}

export class ManualAssignDto {
  @IsUUID('loose')
  propertyId!: string;

  @IsUUID('loose')
  agentUserId!: string;

  @IsString()
  @Length(5, 500)
  reason!: string;
}

export class EndAssignmentDto {
  @IsString()
  @Length(5, 500)
  reason!: string;
}
