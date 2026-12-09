import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error.js';
import { OBJECT_STORAGE } from '../../../common/storage/object-storage.port.js';
import type { ObjectStorage } from '../../../common/storage/object-storage.port.js';
import { stripImageMetadata } from '../domain/image-metadata.js';
import { parseSearch, SearchValidationError } from '../domain/search-params.js';
import type { RawSearchQuery, SearchFilters } from '../domain/search-params.js';
import { LISTING_REPOSITORY } from '../ports/listing.repository.js';
import type {
  ListingDetail,
  ListingRepository,
  PublicMediaItem,
  SearchResult,
} from '../ports/listing.repository.js';

/** Images that can be published with their metadata removed. Other formats are not served publicly. */
const PUBLIC_IMAGE_TYPES = ['image/jpeg', 'image/png'];

/**
 * Public property listings (PRD Module 6, US-046 to US-051). Anyone can search. Only published
 * properties appear, and only the fields the public may see. Owner and agent details, the street
 * address, and exact coordinates are never returned.
 */
@Injectable()
export class ListingsService {
  constructor(
    @Inject(LISTING_REPOSITORY) private readonly repo: ListingRepository,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async search(
    raw: RawSearchQuery,
  ): Promise<
    SearchResult & { limit: number; offset: number; filters: SearchFilters }
  > {
    const filters = parseFilters(raw);
    const result = await this.repo.search(filters);
    return { ...result, limit: filters.limit, offset: filters.offset, filters };
  }

  async detail(propertyId: string): Promise<ListingDetail> {
    const listing = await this.repo.findListing(propertyId);
    if (!listing) throw notFound();
    return listing;
  }

  async media(propertyId: string): Promise<PublicMediaItem[]> {
    if (!(await this.repo.findListing(propertyId))) throw notFound();
    return this.repo.listPublicMedia(propertyId);
  }

  /** The public copy: scanned, published only, with location and camera metadata removed. */
  async image(
    propertyId: string,
    mediaId: string,
  ): Promise<{ body: Buffer; mimeType: string }> {
    const stored = await this.repo.findPublicMedia(propertyId, mediaId);
    if (!stored || !PUBLIC_IMAGE_TYPES.includes(stored.mimeType))
      throw notFound();
    const original = await this.storage.get(stored.storageKey);
    return {
      body: stripImageMetadata(original, stored.mimeType),
      mimeType: stored.mimeType,
    };
  }
}

function parseFilters(raw: RawSearchQuery): SearchFilters {
  try {
    return parseSearch(raw);
  } catch (error) {
    if (error instanceof SearchValidationError) {
      throw new AppError(400, 'VALIDATION_FAILED', error.message, [
        { field: error.field, message: error.message },
      ]);
    }
    throw error;
  }
}

function notFound(): AppError {
  return new AppError(404, 'NOT_FOUND', 'That listing is not available.');
}
