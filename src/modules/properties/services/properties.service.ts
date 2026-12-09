import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Actor } from '../../../common/auth/actor.js';
import { AppError, FieldProblem } from '../../../common/errors/app-error.js';
import { translateDatabaseError } from '../../../common/errors/database-errors.js';
import { AssignmentService } from '../../agents/services/assignment.service.js';
import {
  canTransition,
  previousStatusFor,
  PropertyStatus,
} from '../domain/property-status.js';
import {
  CORE_FIELD_KEYS,
  CoreFieldKey,
  PropertyView,
} from '../domain/property.model.js';
import {
  coreFieldsLocked,
  publishProblems,
  submitProblems,
} from '../domain/property-rules.js';
import { PROPERTY_REPOSITORY } from '../ports/property.repository.js';
import type {
  CityOption,
  CityRef,
  PropertyRepository,
  PropertyScope,
  PropertyWrite,
} from '../ports/property.repository.js';
import {
  CreatePropertyDto,
  ListPropertiesQuery,
  UpdatePropertyDto,
} from '../http/dto/property.dto.js';

const MONEY_KEYS: ReadonlySet<CoreFieldKey> = new Set([
  'rentAmount',
  'securityDeposit',
  'areaValue',
]);

/**
 * Property use cases: listing, editing, the status lifecycle (architecture 4.7), and draft
 * deletion. Access is checked here, not only by role: owners see their properties, assigned
 * agents see theirs, and everything else gets 404 so existence is not revealed.
 */
@Injectable()
export class PropertiesService {
  private readonly logger = new Logger(PropertiesService.name);

  constructor(
    @Inject(PROPERTY_REPOSITORY) private readonly repo: PropertyRepository,
    private readonly assignments: AssignmentService,
  ) {}

  // --- Reads ----------------------------------------------------------------

  async list(
    actor: Actor,
    query: ListPropertiesQuery,
  ): Promise<PropertyView[]> {
    return this.repo.listProperties(scopeFor(actor), {
      status: query.status,
      limit: query.limit,
      offset: query.offset,
    });
  }

  async get(actor: Actor, propertyId: string): Promise<PropertyView> {
    return this.loadReadable(actor, propertyId);
  }

  /** Reference data for the city picker. Any signed-in user may read it. */
  listCities(): Promise<CityOption[]> {
    return this.repo.listCities();
  }

  async statusHistory(actor: Actor, propertyId: string) {
    await this.loadReadable(actor, propertyId);
    return this.repo.listStatusHistory(propertyId);
  }

  // --- Create and edit ------------------------------------------------------

  async create(actor: Actor, dto: CreatePropertyDto): Promise<PropertyView> {
    if (!actor.roles.includes('OWNER')) {
      throw new AppError(
        403,
        'ROLE_NOT_ALLOWED',
        'Only property owners can list a property.',
      );
    }
    const city = await this.requireCity(dto.cityId);
    const id = randomUUID();

    const view = await this.repo
      .insertProperty(
        {
          id,
          propertyCode: newPropertyCode(),
          ownerUserId: actor.userId,
          description: dto.description ?? null,
          name: dto.name,
          propertyType: dto.propertyType,
          addressLine1: dto.addressLine1,
          addressLine2: dto.addressLine2 ?? null,
          locality: dto.locality ?? null,
          cityId: city.id,
          city: city.name,
          state: city.state,
          countryCode: city.countryCode,
          postalCode: dto.postalCode,
          latitude: dto.latitude ?? null,
          longitude: dto.longitude ?? null,
          bedrooms: dto.bedrooms,
          bathrooms: dto.bathrooms,
          areaValue: dto.areaValue,
          areaUnit: dto.areaUnit,
          furnishedStatus: dto.furnishedStatus,
          rentAmount: dto.rentAmount,
          securityDeposit: dto.securityDeposit,
          currency: dto.currency,
          availableFrom: dto.availableFrom,
          inspectionIntervalMonths: dto.inspectionIntervalMonths ?? null,
        },
        actor.userId,
      )
      .catch((error: unknown) => {
        throw translateDatabaseError(error);
      });

    // The property is saved either way. An unplaced property shows in the unassigned queue (US-029).
    try {
      await this.assignments.assignNewProperty(id);
    } catch (error) {
      this.logger.error(
        `Automatic assignment failed for property ${id}: ${(error as Error).message}`,
      );
    }
    return (await this.repo.findProperty(id)) ?? view;
  }

  async update(
    actor: Actor,
    propertyId: string,
    dto: UpdatePropertyDto,
  ): Promise<PropertyView> {
    const current = await this.loadReadable(actor, propertyId);
    const access = editAccessFor(actor, current);
    if (access === 'NONE') {
      throw new AppError(
        403,
        'ROLE_NOT_ALLOWED',
        'You cannot edit this property.',
      );
    }
    if (dto.version !== current.version) throw versionConflict();

    const changedCore = changedCoreKeys(dto, current);
    if (access === 'DESCRIPTION_ONLY' && changedCore.length > 0) {
      throw new AppError(
        403,
        'ROLE_NOT_ALLOWED',
        'Assigned agents can only change the description.',
      );
    }
    if (changedCore.length > 0 && coreFieldsLocked(current.status)) {
      throw new AppError(
        409,
        'PROPERTY_NOT_EDITABLE',
        `Core details cannot change while the property is ${current.status}. Only the description can change.`,
        changedCore.map((field) => ({
          field,
          message: 'This field is locked for the current status.',
        })),
      );
    }

    const city =
      dto.cityId !== undefined && dto.cityId !== current.cityId
        ? await this.requireCity(dto.cityId)
        : null;
    const write = mergeWrite(current, dto, city);

    const updated = await this.repo
      .updateProperty(propertyId, write, dto.version)
      .catch((error: unknown) => {
        throw translateDatabaseError(error);
      });
    if (!updated) throw versionConflict();
    return updated;
  }

  async deleteDraft(
    actor: Actor,
    propertyId: string,
    version: number,
  ): Promise<void> {
    const current = await this.loadReadable(actor, propertyId);
    requireOwnerOrAdmin(actor, current);
    if (current.status !== 'DRAFT') {
      throw new AppError(
        409,
        'PROPERTY_NOT_DRAFT',
        'Only draft properties can be deleted. Deactivate the property instead.',
      );
    }
    if (version !== current.version) throw versionConflict();
    const deleted = await this.repo.softDeleteDraft(propertyId, version);
    if (!deleted) throw versionConflict();
  }

  // --- Status lifecycle -----------------------------------------------------

  /** Owner sends a draft to inspection. Validation problems are returned together. */
  async submit(
    actor: Actor,
    propertyId: string,
    version: number,
  ): Promise<PropertyView> {
    const current = await this.loadReadable(actor, propertyId);
    requireOwnerOrAdmin(actor, current);
    if (current.status !== 'DRAFT') {
      throw invalidTransition(current.status, 'INSPECTION_PENDING');
    }
    const problems: FieldProblem[] = submitProblems(current);
    if (problems.length > 0) {
      throw new AppError(
        422,
        'PROPERTY_INCOMPLETE',
        'Complete the property before submitting it.',
        problems,
      );
    }
    return this.changeStatus(current, 'INSPECTION_PENDING', {
      actor,
      version,
      reason: null,
      publishedAt: null,
    });
  }

  async deactivate(
    actor: Actor,
    propertyId: string,
    version: number,
    reason: string,
  ): Promise<PropertyView> {
    const current = await this.loadReadable(actor, propertyId);
    requireOwnerOrAdmin(actor, current);
    if (current.status === 'OCCUPIED') {
      // An occupied property has an active lease, which the lease module (Sprint 6) will own.
      throw new AppError(
        409,
        'PROPERTY_HAS_ACTIVE_LEASE',
        'A property with an active lease cannot be deactivated.',
      );
    }
    return this.changeStatus(current, 'INACTIVE', {
      actor,
      version,
      reason,
      publishedAt: null,
    });
  }

  async reactivate(
    actor: Actor,
    propertyId: string,
    version: number,
  ): Promise<PropertyView> {
    const current = await this.loadReadable(actor, propertyId);
    requireOwnerOrAdmin(actor, current);
    // Only an inactive property can be reactivated. A draft goes to inspection through submit.
    if (current.status !== 'INACTIVE') {
      throw invalidTransition(current.status, 'INSPECTION_PENDING');
    }
    // Reactivation always re-enters inspection (US-022, architecture 4.7).
    return this.changeStatus(current, 'INSPECTION_PENDING', {
      actor,
      version,
      reason: null,
      publishedAt: null,
    });
  }

  /** The assigned agent (or an administrator) publishes a property that has passed review and has a cover image. */
  async publish(
    actor: Actor,
    propertyId: string,
    version: number,
  ): Promise<PropertyView> {
    const current = await this.loadReadable(actor, propertyId);
    if (
      !actor.roles.includes('ADMIN') &&
      !(actor.roles.includes('AGENT') && isAssignedAgent(actor, current))
    ) {
      throw new AppError(
        403,
        'ROLE_NOT_ALLOWED',
        'Only the assigned agent can publish this property.',
      );
    }
    if (current.status !== 'READY_FOR_REVIEW') {
      throw invalidTransition(current.status, 'PUBLISHED');
    }
    const hasCover = await this.repo.hasAvailableCover(propertyId);
    const problems = publishProblems(current, hasCover);
    if (problems.length > 0) {
      throw new AppError(
        422,
        'PROPERTY_NOT_READY',
        'The property is not ready to publish.',
        problems,
      );
    }
    return this.changeStatus(current, 'PUBLISHED', {
      actor,
      version,
      reason: null,
      publishedAt: new Date(),
    });
  }

  // --- Internals ------------------------------------------------------------

  private async changeStatus(
    current: PropertyView,
    to: PropertyStatus,
    change: {
      actor: Actor;
      version: number;
      reason: string | null;
      publishedAt: Date | null;
    },
  ): Promise<PropertyView> {
    if (change.version !== current.version) throw versionConflict();
    if (!canTransition(current.status, to, current.previousStatus)) {
      throw invalidTransition(current.status, to);
    }
    const updated = await this.repo
      .changeStatus({
        propertyId: current.id,
        expectedVersion: change.version,
        from: current.status,
        to,
        previousStatus: previousStatusFor(
          current.status,
          to,
          current.previousStatus,
        ),
        reason: change.reason,
        actorUserId: change.actor.userId,
        publishedAt: change.publishedAt,
      })
      .catch((error: unknown) => {
        throw translateDatabaseError(error);
      });
    if (!updated) throw versionConflict();
    return updated;
  }

  private async loadReadable(
    actor: Actor,
    propertyId: string,
  ): Promise<PropertyView> {
    const property = await this.repo.findProperty(propertyId);
    if (!property || !canRead(actor, property)) {
      throw new AppError(
        404,
        'PROPERTY_NOT_FOUND',
        'The property does not exist.',
      );
    }
    return property;
  }

  private async requireCity(cityId: string): Promise<CityRef> {
    const city = await this.repo.findCity(cityId);
    if (!city) {
      throw new AppError(
        422,
        'VALIDATION_FAILED',
        'Choose a city from the list.',
        [{ field: 'cityId', message: 'The selected city does not exist.' }],
      );
    }
    return city;
  }
}

function scopeFor(actor: Actor): PropertyScope {
  if (actor.roles.includes('ADMIN')) return { kind: 'ALL' };
  if (actor.roles.includes('OWNER'))
    return { kind: 'OWNER', ownerUserId: actor.userId };
  if (actor.roles.includes('AGENT'))
    return { kind: 'AGENT', agentUserId: actor.userId };
  throw new AppError(
    403,
    'ROLE_NOT_ALLOWED',
    'Your role cannot list properties.',
  );
}

function canRead(actor: Actor, property: PropertyView): boolean {
  return (
    actor.roles.includes('ADMIN') ||
    property.ownerUserId === actor.userId ||
    isAssignedAgent(actor, property)
  );
}

function isAssignedAgent(actor: Actor, property: PropertyView): boolean {
  return property.activeAgent?.userId === actor.userId;
}

function editAccessFor(
  actor: Actor,
  property: PropertyView,
): 'FULL' | 'DESCRIPTION_ONLY' | 'NONE' {
  if (actor.roles.includes('ADMIN') || property.ownerUserId === actor.userId)
    return 'FULL';
  if (isAssignedAgent(actor, property)) return 'DESCRIPTION_ONLY';
  return 'NONE';
}

function requireOwnerOrAdmin(actor: Actor, property: PropertyView): void {
  if (actor.roles.includes('ADMIN') || property.ownerUserId === actor.userId)
    return;
  throw new AppError(
    403,
    'ROLE_NOT_ALLOWED',
    'Only the property owner can do this.',
  );
}

function invalidTransition(from: PropertyStatus, to: PropertyStatus): AppError {
  return new AppError(
    409,
    'PROPERTY_INVALID_TRANSITION',
    `A property in ${from} status cannot move to ${to}.`,
  );
}

function versionConflict(): AppError {
  return new AppError(
    409,
    'VERSION_CONFLICT',
    'This property changed since you loaded it. Reload and try again.',
  );
}

/** Core fields the request changes. Omitted fields are not changes. */
function changedCoreKeys(
  dto: UpdatePropertyDto,
  current: PropertyView,
): CoreFieldKey[] {
  const changed: CoreFieldKey[] = [];
  for (const key of CORE_FIELD_KEYS) {
    const next = dto[key as keyof UpdatePropertyDto];
    if (next === undefined) continue;
    const prev = currentValue(current, key);
    if (!sameValue(key, next, prev)) changed.push(key);
  }
  return changed;
}

function currentValue(current: PropertyView, key: CoreFieldKey): unknown {
  if (key === 'cityId') return current.cityId;
  return current[key];
}

function sameValue(key: CoreFieldKey, next: unknown, prev: unknown): boolean {
  if (MONEY_KEYS.has(key)) return Number(next) === Number(prev);
  return next === prev;
}

function mergeWrite(
  current: PropertyView,
  dto: UpdatePropertyDto,
  city: CityRef | null,
): PropertyWrite {
  return {
    name: dto.name ?? current.name,
    propertyType: dto.propertyType ?? current.propertyType,
    description:
      dto.description !== undefined ? dto.description : current.description,
    addressLine1: dto.addressLine1 ?? current.addressLine1,
    addressLine2:
      dto.addressLine2 !== undefined ? dto.addressLine2 : current.addressLine2,
    locality: dto.locality !== undefined ? dto.locality : current.locality,
    cityId: city?.id ?? current.cityId,
    city: city?.name ?? current.city,
    state: city?.state ?? current.state,
    countryCode: city?.countryCode ?? current.countryCode,
    postalCode: dto.postalCode ?? current.postalCode,
    latitude: dto.latitude !== undefined ? dto.latitude : current.latitude,
    longitude: dto.longitude !== undefined ? dto.longitude : current.longitude,
    bedrooms: dto.bedrooms ?? current.bedrooms,
    bathrooms: dto.bathrooms ?? current.bathrooms,
    areaValue: dto.areaValue ?? current.areaValue,
    areaUnit: dto.areaUnit ?? current.areaUnit,
    furnishedStatus: dto.furnishedStatus ?? current.furnishedStatus,
    rentAmount: dto.rentAmount ?? current.rentAmount,
    securityDeposit: dto.securityDeposit ?? current.securityDeposit,
    currency: dto.currency ?? current.currency,
    availableFrom: dto.availableFrom ?? current.availableFrom,
    inspectionIntervalMonths:
      dto.inspectionIntervalMonths !== undefined
        ? dto.inspectionIntervalMonths
        : current.inspectionIntervalMonths,
  };
}

/** PRP- followed by 10 random hex characters. Unique among live properties (uq_properties__code_live). */
function newPropertyCode(): string {
  return `PRP-${randomBytes(5).toString('hex').toUpperCase()}`;
}
