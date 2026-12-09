import { Module } from '@nestjs/common';
import { PropertiesModule } from '../properties/properties.module.js';
import { PgApplicationRepository } from './infrastructure/pg-application.repository.js';
import { APPLICATION_REPOSITORY } from './ports/application.repository.js';
import { ApplicationsController } from './http/applications.controller.js';
import { ApplicationsService } from './services/applications.service.js';

@Module({
  imports: [PropertiesModule],
  controllers: [ApplicationsController],
  providers: [
    PgApplicationRepository,
    { provide: APPLICATION_REPOSITORY, useExisting: PgApplicationRepository },
    ApplicationsService,
  ],
})
export class ApplicationsModule {}
