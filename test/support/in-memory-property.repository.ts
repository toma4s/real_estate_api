import type { PropertyStatus } from '../../src/modules/properties/domain/property-status.js';
import type { PropertyView } from '../../src/modules/properties/domain/property.model.js';
import type {
  CityOption,
  CityRef,
  NewProperty,
  PropertyRepository,
  PropertyScope,
  PropertyWrite,
  StatusChange,
  StatusHistoryEntry,
} from '../../src/modules/properties/ports/property.repository.js';
import type { InMemoryStore } from './in-memory-store.js';

/** In-memory PropertyRepository over a shared InMemoryStore. Mirrors the SQL adapter's rules. */
export class InMemoryPropertyRepository implements PropertyRepository {
  constructor(private readonly store: InMemoryStore) {}

  async findCity(cityId: string): Promise<CityRef | null> {
    return this.store.cities.get(cityId) ?? null;
  }

  async insertProperty(
    input: NewProperty,
    actorUserId: string,
  ): Promise<PropertyView> {
    const now = new Date().toISOString();
    const view: PropertyView = {
      id: input.id,
      propertyCode: input.propertyCode,
      ownerUserId: input.ownerUserId,
      name: input.name,
      propertyType: input.propertyType,
      description: input.description,
      addressLine1: input.addressLine1,
      addressLine2: input.addressLine2,
      locality: input.locality,
      cityId: input.cityId,
      city: input.city,
      state: input.state,
      countryCode: input.countryCode,
      postalCode: input.postalCode,
      latitude: input.latitude,
      longitude: input.longitude,
      bedrooms: input.bedrooms,
      bathrooms: input.bathrooms,
      areaValue: input.areaValue,
      areaUnit: input.areaUnit,
      furnishedStatus: input.furnishedStatus,
      rentAmount: input.rentAmount,
      securityDeposit: input.securityDeposit,
      currency: input.currency,
      availableFrom: input.availableFrom,
      inspectionIntervalMonths: input.inspectionIntervalMonths,
      status: 'DRAFT',
      previousStatus: null,
      statusChangedAt: now,
      publishedAt: null,
      version: 1,
      activeAgent: null,
      createdAt: now,
      updatedAt: now,
    };
    this.store.properties.set(input.id, { view, deleted: false });
    this.store.statusHistory.push({
      propertyId: input.id,
      fromStatus: null,
      toStatus: 'DRAFT',
      changedByUserId: actorUserId,
      changedAt: now,
      reason: null,
    });
    return this.findProperty(input.id) as Promise<PropertyView>;
  }

  async findProperty(propertyId: string): Promise<PropertyView | null> {
    return this.store.propertyWithAgent(propertyId);
  }

  async listProperties(
    scope: PropertyScope,
    filter: { status?: PropertyStatus; limit: number; offset: number },
  ): Promise<PropertyView[]> {
    const rows: PropertyView[] = [];
    for (const stored of this.store.properties.values()) {
      if (stored.deleted) continue;
      const view = this.store.propertyWithAgent(stored.view.id);
      if (!view) continue;
      if (scope.kind === 'OWNER' && view.ownerUserId !== scope.ownerUserId)
        continue;
      if (
        scope.kind === 'AGENT' &&
        view.activeAgent?.userId !== scope.agentUserId
      )
        continue;
      if (filter.status && view.status !== filter.status) continue;
      rows.push(view);
    }
    return rows.slice(filter.offset, filter.offset + filter.limit);
  }

  async updateProperty(
    propertyId: string,
    write: PropertyWrite,
    expectedVersion: number,
  ): Promise<PropertyView | null> {
    const stored = this.store.properties.get(propertyId);
    if (!stored || stored.deleted || stored.view.version !== expectedVersion)
      return null;
    stored.view = {
      ...stored.view,
      ...write,
      version: stored.view.version + 1,
      updatedAt: new Date().toISOString(),
    };
    return this.findProperty(propertyId);
  }

  async changeStatus(change: StatusChange): Promise<PropertyView | null> {
    const stored = this.store.properties.get(change.propertyId);
    if (
      !stored ||
      stored.deleted ||
      stored.view.version !== change.expectedVersion ||
      stored.view.status !== change.from
    ) {
      return null;
    }
    const now = new Date().toISOString();
    stored.view = {
      ...stored.view,
      status: change.to,
      previousStatus: change.previousStatus,
      statusChangedAt: now,
      publishedAt: change.publishedAt
        ? change.publishedAt.toISOString()
        : stored.view.publishedAt,
      version: stored.view.version + 1,
      updatedAt: now,
    };
    this.store.statusHistory.push({
      propertyId: change.propertyId,
      fromStatus: change.from,
      toStatus: change.to,
      changedByUserId: change.actorUserId,
      changedAt: now,
      reason: change.reason,
    });
    return this.findProperty(change.propertyId);
  }

  async softDeleteDraft(
    propertyId: string,
    expectedVersion: number,
  ): Promise<boolean> {
    const stored = this.store.properties.get(propertyId);
    if (
      !stored ||
      stored.deleted ||
      stored.view.version !== expectedVersion ||
      stored.view.status !== 'DRAFT'
    ) {
      return false;
    }
    stored.deleted = true;
    stored.view = { ...stored.view, version: stored.view.version + 1 };
    for (const assignment of this.store.assignments) {
      if (
        assignment.propertyId === propertyId &&
        assignment.status === 'ACTIVE'
      ) {
        assignment.status = 'ENDED';
        assignment.endedAt = new Date();
        assignment.endedReason = 'PROPERTY_DEACTIVATED';
      }
    }
    return true;
  }

  async listStatusHistory(propertyId: string): Promise<StatusHistoryEntry[]> {
    return this.store.statusHistory
      .filter((entry) => entry.propertyId === propertyId)
      .map(({ propertyId: _ignored, ...entry }) => entry);
  }

  async listCities(): Promise<CityOption[]> {
    return [...this.store.cities.values()].map((c) => ({
      id: c.id,
      name: c.name,
      state: c.state,
      countryCode: c.countryCode,
    }));
  }

  async hasAvailableCover(propertyId: string): Promise<boolean> {
    return this.store.media.some((row) => {
      if (row.propertyId !== propertyId || !row.isCover || row.deleted)
        return false;
      return this.store.files.get(row.fileId)?.status === 'AVAILABLE';
    });
  }
}
