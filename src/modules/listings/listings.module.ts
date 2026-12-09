import { Module } from '@nestjs/common';
import { fileStorageProviders } from '../../common/security/file-storage.providers.js';
import { PgListingRepository } from './infrastructure/pg-listing.repository.js';
import { LISTING_REPOSITORY } from './ports/listing.repository.js';
import { ListingsController } from './http/listings.controller.js';
import { ListingsService } from './services/listings.service.js';

@Module({
  controllers: [ListingsController],
  providers: [
    ...fileStorageProviders,
    PgListingRepository,
    { provide: LISTING_REPOSITORY, useExisting: PgListingRepository },
    ListingsService,
  ],
})
export class ListingsModule {}
