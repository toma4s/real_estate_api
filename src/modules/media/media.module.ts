import { Module } from '@nestjs/common';
import { fileStorageProviders } from '../../common/security/file-storage.providers.js';
import { PropertiesModule } from '../properties/properties.module.js';
import { PgMediaRepository } from './infrastructure/pg-media.repository.js';
import { MediaController } from './http/media.controller.js';
import { MEDIA_REPOSITORY } from './ports/media.repository.js';
import { MediaService } from './services/media.service.js';

@Module({
  imports: [PropertiesModule],
  controllers: [MediaController],
  providers: [
    ...fileStorageProviders,
    PgMediaRepository,
    { provide: MEDIA_REPOSITORY, useExisting: PgMediaRepository },
    MediaService,
  ],
})
export class MediaModule {}
