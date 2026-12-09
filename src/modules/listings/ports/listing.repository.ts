import type {
  FurnishedStatus,
  PropertyType,
} from '../../properties/domain/property.model.js';
import type { SearchFilters } from '../domain/search-params.js';

export interface ListingCard {
  id: string;
  name: string;
  propertyType: PropertyType;
  city: string;
  locality: string | null;
  rentAmount: string;
  currency: string;
  bedrooms: number;
  bathrooms: number;
  areaValue: string;
  areaUnit: string;
  furnishedStatus: FurnishedStatus;
  availableFrom: string;
  coverMediaId: string | null;
  distanceKm: number | null;
}

export interface ListingDetail extends ListingCard {
  description: string | null;
  state: string;
  postalCode: string;
  /** Rounded to about 100 metres. The exact address is not published. */
  latitude: number | null;
  longitude: number | null;
  publishedAt: string | null;
}

export interface PublicMediaItem {
  id: string;
  category: string;
  roomLabel: string | null;
  isCover: boolean;
  sortOrder: number;
}

export interface SearchResult {
  items: ListingCard[];
  total: number;
}

export interface ListingRepository {
  search(filters: SearchFilters): Promise<SearchResult>;
  findListing(propertyId: string): Promise<ListingDetail | null>;
  listPublicMedia(propertyId: string): Promise<PublicMediaItem[]>;
  /** The stored original of a public image, or null when it is not public (not published, removed, or not scanned). */
  findPublicMedia(
    propertyId: string,
    mediaId: string,
  ): Promise<{ storageKey: string; mimeType: string } | null>;
}

export const LISTING_REPOSITORY = Symbol('LISTING_REPOSITORY');
