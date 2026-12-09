import { Module } from '@nestjs/common';
import { fileStorageProviders } from '../../common/security/file-storage.providers.js';
import { PropertiesModule } from '../properties/properties.module.js';
import { PgDocumentRepository } from './infrastructure/pg-document.repository.js';
import {
  DocumentLinksController,
  PropertyDocumentsController,
} from './http/documents.controller.js';
import { DOCUMENT_REPOSITORY } from './ports/document.repository.js';
import { DocumentsService } from './services/documents.service.js';

@Module({
  imports: [PropertiesModule],
  controllers: [PropertyDocumentsController, DocumentLinksController],
  providers: [
    ...fileStorageProviders,
    PgDocumentRepository,
    { provide: DOCUMENT_REPOSITORY, useExisting: PgDocumentRepository },
    DocumentsService,
  ],
})
export class DocumentsModule {}
