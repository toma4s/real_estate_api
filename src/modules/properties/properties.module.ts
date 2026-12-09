import { Module } from '@nestjs/common';
import { AgentsModule } from '../agents/agents.module.js';
import { PgPropertyRepository } from './infrastructure/pg-property.repository.js';
import { PropertiesController } from './http/properties.controller.js';
import { ReferenceController } from './http/reference.controller.js';
import { PropertiesService } from './services/properties.service.js';
import { PROPERTY_REPOSITORY } from './ports/property.repository.js';

@Module({
  imports: [AgentsModule],
  controllers: [PropertiesController, ReferenceController],
  providers: [
    PgPropertyRepository,
    { provide: PROPERTY_REPOSITORY, useExisting: PgPropertyRepository },
    PropertiesService,
  ],
  exports: [PropertiesService, PROPERTY_REPOSITORY],
})
export class PropertiesModule {}
