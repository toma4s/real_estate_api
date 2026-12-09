import { Module } from '@nestjs/common';
import { fileStorageProviders } from '../../common/security/file-storage.providers.js';
import { PropertiesModule } from '../properties/properties.module.js';
import { PgInspectionRepository } from './infrastructure/pg-inspection.repository.js';
import { INSPECTION_REPOSITORY } from './ports/inspection.repository.js';
import {
  InspectionPhotosController,
  InspectionsController,
  PropertyInspectionsController,
} from './http/inspections.controller.js';
import { InspectionsService } from './services/inspections.service.js';

@Module({
  imports: [PropertiesModule],
  controllers: [
    PropertyInspectionsController,
    InspectionsController,
    InspectionPhotosController,
  ],
  providers: [
    ...fileStorageProviders,
    PgInspectionRepository,
    { provide: INSPECTION_REPOSITORY, useExisting: PgInspectionRepository },
    InspectionsService,
  ],
})
export class InspectionsModule {}
