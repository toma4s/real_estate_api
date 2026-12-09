import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentActor, Roles } from '../../../common/auth/decorators.js';
import type { Actor } from '../../../common/auth/actor.js';
import { PropertiesService } from '../services/properties.service.js';
import {
  CreatePropertyDto,
  DeactivateDto,
  ListPropertiesQuery,
  UpdatePropertyDto,
  VersionDto,
} from './dto/property.dto.js';

@Controller('properties')
export class PropertiesController {
  constructor(private readonly properties: PropertiesService) {}

  @Get()
  @Roles('OWNER', 'AGENT', 'ADMIN')
  list(@CurrentActor() actor: Actor, @Query() query: ListPropertiesQuery) {
    return this.properties.list(actor, query);
  }

  @Post()
  @Roles('OWNER')
  create(@CurrentActor() actor: Actor, @Body() body: CreatePropertyDto) {
    return this.properties.create(actor, body);
  }

  @Get(':propertyId')
  @Roles('OWNER', 'AGENT', 'ADMIN')
  get(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
  ) {
    return this.properties.get(actor, propertyId);
  }

  @Patch(':propertyId')
  @Roles('OWNER', 'AGENT', 'ADMIN')
  update(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Body() body: UpdatePropertyDto,
  ) {
    return this.properties.update(actor, propertyId, body);
  }

  @Delete(':propertyId')
  @Roles('OWNER', 'ADMIN')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteDraft(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Body() body: VersionDto,
  ): Promise<void> {
    await this.properties.deleteDraft(actor, propertyId, body.version);
  }

  @Post(':propertyId/submit')
  @Roles('OWNER', 'ADMIN')
  submit(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Body() body: VersionDto,
  ) {
    return this.properties.submit(actor, propertyId, body.version);
  }

  @Post(':propertyId/deactivate')
  @Roles('OWNER', 'ADMIN')
  deactivate(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Body() body: DeactivateDto,
  ) {
    return this.properties.deactivate(
      actor,
      propertyId,
      body.version,
      body.reason,
    );
  }

  @Post(':propertyId/reactivate')
  @Roles('OWNER', 'ADMIN')
  reactivate(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Body() body: VersionDto,
  ) {
    return this.properties.reactivate(actor, propertyId, body.version);
  }

  @Post(':propertyId/publish')
  @Roles('AGENT', 'ADMIN')
  publish(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Body() body: VersionDto,
  ) {
    return this.properties.publish(actor, propertyId, body.version);
  }

  @Get(':propertyId/status-history')
  @Roles('OWNER', 'AGENT', 'ADMIN')
  statusHistory(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
  ) {
    return this.properties.statusHistory(actor, propertyId);
  }
}
