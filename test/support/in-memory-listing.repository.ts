import type {
  ListingCard,
  ListingDetail,
  ListingRepository,
  PublicMediaItem,
  SearchResult,
} from '../../src/modules/listings/ports/listing.repository.js';
import type { SearchFilters } from '../../src/modules/listings/domain/search-params.js';
import type { InMemoryStore } from './in-memory-store.js';

/**
 * In-memory listing repository. It applies the same filter and sort rules as the SQL adapter,
 * so public visibility can be tested end to end. The SQL itself is checked by pg-smoke.
 */
export class InMemoryListingRepository implements ListingRepository {
  constructor(private readonly store: InMemoryStore) {}

  async search(filters: SearchFilters): Promise<SearchResult> {
    const q = filters.q?.toLowerCase() ?? null;
    let rows = [...this.store.properties.values()]
      .filter((stored) => !stored.deleted && stored.view.status === 'PUBLISHED')
      .map((stored) => ({
        view: stored.view,
        distance: distanceFor(
          filters,
          stored.view.latitude,
          stored.view.longitude,
        ),
      }))
      .filter(({ view, distance }) => {
        if (
          q !== null &&
          ![view.name, view.city, view.locality ?? ''].some((text) =>
            text.toLowerCase().includes(q),
          )
        )
          return false;
        if (filters.cityId !== null && view.cityId !== filters.cityId)
          return false;
        if (
          filters.propertyType !== null &&
          view.propertyType !== filters.propertyType
        )
          return false;
        if (
          filters.furnished !== null &&
          view.furnishedStatus !== filters.furnished
        )
          return false;
        if (
          filters.minRent !== null &&
          Number(view.rentAmount) < Number(filters.minRent)
        )
          return false;
        if (
          filters.maxRent !== null &&
          Number(view.rentAmount) > Number(filters.maxRent)
        )
          return false;
        if (filters.minBedrooms !== null && view.bedrooms < filters.minBedrooms)
          return false;
        if (
          filters.minBathrooms !== null &&
          view.bathrooms < filters.minBathrooms
        )
          return false;
        if (
          filters.availableBy !== null &&
          view.availableFrom > filters.availableBy
        )
          return false;
        if (
          filters.radiusKm !== null &&
          (distance === null || distance > filters.radiusKm)
        )
          return false;
        return true;
      });

    rows = rows.sort((a, b) => {
      if (filters.sort === 'rent_asc')
        return (
          Number(a.view.rentAmount) - Number(b.view.rentAmount) ||
          a.view.id.localeCompare(b.view.id)
        );
      if (filters.sort === 'rent_desc')
        return (
          Number(b.view.rentAmount) - Number(a.view.rentAmount) ||
          a.view.id.localeCompare(b.view.id)
        );
      if (filters.sort === 'distance')
        return (
          (a.distance ?? 0) - (b.distance ?? 0) ||
          a.view.id.localeCompare(b.view.id)
        );
      return (
        b.view.createdAt.localeCompare(a.view.createdAt) ||
        a.view.id.localeCompare(b.view.id)
      );
    });

    const items = rows
      .slice(filters.offset, filters.offset + filters.limit)
      .map(({ view, distance }) => this.card(view.id, distance));
    return {
      items: items.filter((item): item is ListingCard => item !== null),
      total: rows.length,
    };
  }

  async findListing(propertyId: string): Promise<ListingDetail | null> {
    const stored = this.store.properties.get(propertyId);
    if (!stored || stored.deleted || stored.view.status !== 'PUBLISHED')
      return null;
    const view = stored.view;
    const card = this.card(propertyId, null);
    if (!card) return null;
    return {
      ...card,
      description: view.description,
      state: view.state,
      postalCode: view.postalCode,
      latitude:
        view.latitude === null ? null : Math.round(view.latitude * 1000) / 1000,
      longitude:
        view.longitude === null
          ? null
          : Math.round(view.longitude * 1000) / 1000,
      publishedAt: view.publishedAt,
    };
  }

  async listPublicMedia(propertyId: string): Promise<PublicMediaItem[]> {
    return this.store.media
      .filter(
        (m) =>
          m.propertyId === propertyId &&
          !m.deleted &&
          this.isPublicFile(m.fileId),
      )
      .sort(
        (a, b) =>
          Number(b.isCover) - Number(a.isCover) || a.sortOrder - b.sortOrder,
      )
      .map((m) => ({
        id: m.id,
        category: m.category,
        roomLabel: m.roomLabel,
        isCover: m.isCover,
        sortOrder: m.sortOrder,
      }));
  }

  async findPublicMedia(
    propertyId: string,
    mediaId: string,
  ): Promise<{ storageKey: string; mimeType: string } | null> {
    const row = this.store.media.find(
      (m) => m.id === mediaId && m.propertyId === propertyId && !m.deleted,
    );
    if (!row || !this.isPublicFile(row.fileId)) return null;
    const file = this.store.files.get(row.fileId);
    return file?.mimeType
      ? { storageKey: file.storageKey, mimeType: file.mimeType }
      : null;
  }

  private isPublicFile(fileId: string): boolean {
    return this.store.files.get(fileId)?.status === 'AVAILABLE';
  }

  /** Card for a published property, or null when it is not published. */
  private card(
    propertyId: string,
    distance: number | null,
  ): ListingCard | null {
    const stored = this.store.properties.get(propertyId);
    if (!stored || stored.deleted || stored.view.status !== 'PUBLISHED')
      return null;
    const view = stored.view;
    const cover = this.store.media.find(
      (m) =>
        m.propertyId === propertyId &&
        m.isCover &&
        !m.deleted &&
        this.isPublicFile(m.fileId),
    );
    return {
      id: view.id,
      name: view.name,
      propertyType: view.propertyType,
      city: view.city,
      locality: view.locality,
      rentAmount: view.rentAmount,
      currency: view.currency,
      bedrooms: view.bedrooms,
      bathrooms: view.bathrooms,
      areaValue: view.areaValue,
      areaUnit: view.areaUnit,
      furnishedStatus: view.furnishedStatus,
      availableFrom: view.availableFrom,
      coverMediaId: cover?.id ?? null,
      distanceKm: distance === null ? null : Math.round(distance * 100) / 100,
    };
  }
}

/** Great-circle distance in km between the search point and the property. Null when either point is missing. */
function distanceFor(
  filters: SearchFilters,
  lat: number | null,
  lng: number | null,
): number | null {
  if (
    filters.latitude === null ||
    filters.longitude === null ||
    lat === null ||
    lng === null
  )
    return null;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat - filters.latitude);
  const dLng = toRad(lng - filters.longitude);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(filters.latitude)) *
      Math.cos(toRad(lat)) *
      Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}
