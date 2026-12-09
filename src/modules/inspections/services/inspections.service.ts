import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import type { Actor } from '../../../common/auth/actor.js';
import { AppError, FieldProblem } from '../../../common/errors/app-error.js';
import { translateDatabaseError } from '../../../common/errors/database-errors.js';
import { OBJECT_STORAGE } from '../../../common/storage/object-storage.port.js';
import type { ObjectStorage } from '../../../common/storage/object-storage.port.js';
import {
  ScannerUnavailableError,
  VIRUS_SCANNER,
} from '../../../common/security/virus-scanner.port.js';
import type { VirusScanner } from '../../../common/security/virus-scanner.port.js';
import {
  detectImage,
  MAX_IMAGE_BYTES,
} from '../../media/domain/image-detection.js';
import { PROPERTY_REPOSITORY } from '../../properties/ports/property.repository.js';
import type { PropertyRepository } from '../../properties/ports/property.repository.js';
import { PropertiesService } from '../../properties/services/properties.service.js';
import {
  CONDITIONS,
  INSPECTION_AREAS,
  isOpen,
  overallScore,
  reminderDueAt,
  SCHEDULABLE_TYPES,
  SCORE_FORMULA_VERSION,
  scoreFor,
} from '../domain/inspection-rules.js';
import type {
  Condition,
  InspectionArea,
  SchedulableType,
} from '../domain/inspection-rules.js';
import { INSPECTION_REPOSITORY } from '../ports/inspection.repository.js';
import type {
  AmendmentView,
  InspectionRepository,
  InspectionView,
  OverdueView,
  PhotoView,
} from '../ports/inspection.repository.js';

export interface UploadedPhoto {
  buffer: Buffer;
  originalname?: string;
  size: number;
}

/**
 * Property inspections (PRD Module 4, US-030 to US-038). The inspector rates each area, can
 * attach photos, and submits. Submitting an initial inspection moves the property to
 * READY_FOR_REVIEW. Changes after submission are amendments, and each one is recorded.
 */
@Injectable()
export class InspectionsService {
  private readonly logger = new Logger(InspectionsService.name);

  constructor(
    @Inject(INSPECTION_REPOSITORY) private readonly repo: InspectionRepository,
    @Inject(PROPERTY_REPOSITORY)
    private readonly propertyRepo: PropertyRepository,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(VIRUS_SCANNER) private readonly scanner: VirusScanner,
    private readonly properties: PropertiesService,
  ) {}

  // --- Scheduling and reading ---------------------------------------------

  async schedule(
    actor: Actor,
    propertyId: string,
    input: { type: SchedulableType; scheduledFor: Date },
  ): Promise<InspectionView> {
    const property = await this.properties.get(actor, propertyId);
    if (property.activeAgent?.userId !== actor.userId) {
      throw new AppError(
        403,
        'ROLE_NOT_ALLOWED',
        'Only the agent assigned to this property can schedule an inspection.',
      );
    }
    if (!(SCHEDULABLE_TYPES as readonly string[]).includes(input.type)) {
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        'Choose an inspection type.',
        [
          {
            field: 'type',
            message: 'Choose Initial, Routine, or Maintenance.',
          },
        ],
      );
    }
    const now = new Date();
    if (input.scheduledFor.getTime() <= now.getTime()) {
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        'Choose a date and time in the future.',
        [
          {
            field: 'scheduledFor',
            message: 'The inspection must be in the future.',
          },
        ],
      );
    }
    if (input.type === 'INITIAL' && property.status !== 'INSPECTION_PENDING') {
      throw new AppError(
        409,
        'PROPERTY_NOT_INSPECTABLE',
        'An initial inspection is only needed while the property is awaiting inspection.',
      );
    }
    if (
      input.type !== 'INITIAL' &&
      !['PUBLISHED', 'OCCUPIED', 'MAINTENANCE', 'READY_FOR_REVIEW'].includes(
        property.status,
      )
    ) {
      throw new AppError(
        409,
        'PROPERTY_NOT_INSPECTABLE',
        'This property cannot be inspected in its current status.',
      );
    }
    if (await this.repo.hasOpenInspection(propertyId)) {
      throw new AppError(
        409,
        'INSPECTION_OPEN',
        'This property already has an inspection that is scheduled or in progress.',
      );
    }

    const id = randomUUID();
    await this.repo
      .createInspection({
        id,
        code: `INS-${randomBytes(5).toString('hex').toUpperCase()}`,
        propertyId,
        type: input.type,
        scheduledFor: input.scheduledFor,
        inspectorUserId: actor.userId,
        reminderDueAt: reminderDueAt(input.scheduledFor, now),
      })
      .catch((error: unknown) => {
        throw translateDatabaseError(error);
      });
    return this.requireInspection(id);
  }

  async listForProperty(
    actor: Actor,
    propertyId: string,
  ): Promise<InspectionView[]> {
    await this.properties.get(actor, propertyId);
    return this.repo.listForProperty(propertyId);
  }

  async get(actor: Actor, inspectionId: string): Promise<InspectionView> {
    const inspection = await this.requireInspection(inspectionId);
    await this.properties.get(actor, inspection.propertyId);
    return inspection;
  }

  async overdue(actor: Actor): Promise<OverdueView[]> {
    if (actor.roles.includes('ADMIN')) return this.repo.listOverdue(null);
    if (actor.roles.includes('AGENT'))
      return this.repo.listOverdue(actor.userId);
    throw new AppError(
      403,
      'ROLE_NOT_ALLOWED',
      'Your role cannot view overdue inspections.',
    );
  }

  // --- Conducting the inspection ------------------------------------------

  async start(
    actor: Actor,
    inspectionId: string,
    version: number,
  ): Promise<InspectionView> {
    const inspection = await this.requireInspector(actor, inspectionId);
    this.requireVersion(inspection, version);
    if (inspection.status !== 'SCHEDULED') {
      throw invalidState(inspection.status, 'start');
    }
    await this.moveOrConflict({
      inspectionId,
      expectedVersion: version,
      from: ['SCHEDULED'],
      to: 'IN_PROGRESS',
      startedAt: new Date(),
    });
    return this.requireInspection(inspectionId);
  }

  /** Rates one area. Allowed while the inspection is in progress; after submission use an amendment. */
  async rate(
    actor: Actor,
    inspectionId: string,
    area: string,
    input: { condition: string; notes: string | null },
  ): Promise<InspectionView> {
    const inspection = await this.requireInspector(actor, inspectionId);
    const checkedArea = requireArea(area);
    const condition = requireCondition(input.condition);
    if (inspection.status !== 'IN_PROGRESS')
      throw invalidState(inspection.status, 'rate an area');
    await this.repo.rateItem({
      inspectionId,
      area: checkedArea,
      condition,
      score: scoreFor(condition),
      notes: input.notes,
      ratedByUserId: actor.userId,
    });
    return this.requireInspection(inspectionId);
  }

  async uploadPhoto(
    actor: Actor,
    inspectionId: string,
    area: string,
    file: UploadedPhoto,
  ): Promise<PhotoView> {
    await this.requireInspector(actor, inspectionId);
    const checkedArea = requireArea(area);
    const inspection = await this.requireInspection(inspectionId);
    if (inspection.status !== 'IN_PROGRESS')
      throw invalidState(inspection.status, 'add photos');
    if (file.size > MAX_IMAGE_BYTES)
      throw new AppError(
        413,
        'PAYLOAD_TOO_LARGE',
        'Photos can be up to 25 MB.',
      );
    const detected = detectImage(file.buffer);
    if (!detected) {
      throw new AppError(
        422,
        'UNSUPPORTED_MEDIA_TYPE',
        'Upload a JPEG, PNG, WebP, or HEIC photo.',
        [{ field: 'file', message: 'The file is not a supported image.' }],
      );
    }

    const fileId = randomUUID();
    const storageKey = `inspections/${inspectionId}/${fileId}.${detected.extension}`;
    await this.storage.put(storageKey, file.buffer, detected.mime);
    try {
      await this.repo.insertPhoto({
        fileId,
        inspectionId,
        area: checkedArea,
        storageKey,
        originalFilename: sanitise(file.originalname),
        mimeType: detected.mime,
        sizeBytes: file.buffer.length,
        sha256: createHash('sha256').update(file.buffer).digest(),
        uploadedByUserId: actor.userId,
      });
    } catch (error) {
      await this.storage.delete(storageKey).catch(() => undefined);
      throw translateDatabaseError(error);
    }
    await this.scan(fileId, file.buffer, detected.mime);
    const photo = (await this.repo.listPhotos(inspectionId)).find(
      (p) => p.fileId === fileId,
    );
    if (!photo) throw new Error('Photo disappeared after upload');
    return photo;
  }

  /** Submission needs every area rated. Returns each unrated area as a field problem. */
  async submit(
    actor: Actor,
    inspectionId: string,
    version: number,
  ): Promise<InspectionView> {
    const inspection = await this.requireInspector(actor, inspectionId);
    this.requireVersion(inspection, version);
    if (inspection.status !== 'IN_PROGRESS')
      throw invalidState(inspection.status, 'submit');

    const unrated: FieldProblem[] = inspection.items
      .filter((item) => item.condition === null)
      .map((item) => ({
        field: item.area,
        message: 'Rate this area before submitting.',
      }));
    if (unrated.length > 0) {
      throw new AppError(
        422,
        'INSPECTION_INCOMPLETE',
        'Rate every area before submitting the inspection.',
        unrated,
      );
    }

    const score = overallScore(inspection.items.map((item) => item.score));
    await this.moveOrConflict({
      inspectionId,
      expectedVersion: version,
      from: ['IN_PROGRESS'],
      to: 'SUBMITTED',
      submittedAt: new Date(),
      overallScore: score,
      scoreFormulaVersion: SCORE_FORMULA_VERSION,
    });

    if (inspection.inspectionType === 'INITIAL') {
      await this.markReadyForReview(inspection.propertyId, actor.userId);
    }
    return this.requireInspection(inspectionId);
  }

  async cancel(
    actor: Actor,
    inspectionId: string,
    version: number,
    reason: string,
  ): Promise<InspectionView> {
    const inspection = await this.requireInspection(inspectionId);
    if (
      inspection.inspectorUserId !== actor.userId &&
      !actor.roles.includes('ADMIN')
    ) {
      throw new AppError(
        403,
        'ROLE_NOT_ALLOWED',
        'Only the inspector or an administrator can cancel this inspection.',
      );
    }
    this.requireVersion(inspection, version);
    if (!isOpen(inspection.status))
      throw invalidState(inspection.status, 'cancel');
    await this.moveOrConflict({
      inspectionId,
      expectedVersion: version,
      from: ['SCHEDULED', 'IN_PROGRESS'],
      to: 'CANCELLED',
      cancelledAt: new Date(),
      cancelReason: reason,
    });
    return this.requireInspection(inspectionId);
  }

  /**
   * A change to a submitted inspection. It is recorded with the old and new values, and the
   * overall score is recalculated. Only the inspector or an administrator can amend.
   */
  async amend(
    actor: Actor,
    inspectionId: string,
    input: {
      area: string;
      condition: string;
      notes: string | null;
      reason: string;
    },
  ): Promise<InspectionView> {
    const inspection = await this.requireInspection(inspectionId);
    if (
      inspection.inspectorUserId !== actor.userId &&
      !actor.roles.includes('ADMIN')
    ) {
      throw new AppError(
        403,
        'ROLE_NOT_ALLOWED',
        'Only the inspector or an administrator can amend this inspection.',
      );
    }
    if (
      inspection.status !== 'SUBMITTED' &&
      inspection.status !== 'COMPLETED'
    ) {
      throw invalidState(inspection.status, 'amend');
    }
    const area = requireArea(input.area);
    const condition = requireCondition(input.condition);
    const before = inspection.items.find((item) => item.area === area);
    if (!before)
      throw new AppError(
        404,
        'INSPECTION_NOT_FOUND',
        'That area is not part of this inspection.',
      );

    const after = { condition, score: scoreFor(condition), notes: input.notes };
    await this.repo.insertAmendment({
      inspectionId,
      itemArea: area,
      amendedByUserId: actor.userId,
      reason: input.reason,
      oldValues: {
        condition: before.condition,
        score: before.score,
        notes: before.notes,
      },
      newValues: after,
    });
    await this.repo.rateItem({
      inspectionId,
      area,
      condition,
      score: after.score,
      notes: input.notes,
      ratedByUserId: actor.userId,
    });

    const items = inspection.items.map((item) =>
      item.area === area ? { ...item, score: after.score } : item,
    );
    await this.repo.setOverallScore(
      inspectionId,
      overallScore(items.map((item) => item.score)),
    );
    return this.requireInspection(inspectionId);
  }

  async amendments(
    actor: Actor,
    inspectionId: string,
  ): Promise<AmendmentView[]> {
    const inspection = await this.requireInspection(inspectionId);
    await this.properties.get(actor, inspection.propertyId);
    return this.repo.listAmendments(inspectionId);
  }

  // --- Report and photos ---------------------------------------------------

  /** Everything a report needs. Only scanned photos are included. Printing to PDF happens in the browser. */
  async report(actor: Actor, inspectionId: string) {
    const inspection = await this.requireInspection(inspectionId);
    const property = await this.properties.get(actor, inspection.propertyId);
    const photos = (await this.repo.listPhotos(inspectionId)).filter(
      (photo) => photo.status === 'AVAILABLE',
    );
    const amendments = await this.repo.listAmendments(inspectionId);
    return {
      inspection,
      property: {
        id: property.id,
        propertyCode: property.propertyCode,
        name: property.name,
        address: [
          property.addressLine1,
          property.addressLine2,
          property.locality,
          property.city,
          property.state,
          property.postalCode,
        ]
          .filter(Boolean)
          .join(', '),
      },
      scoreFormulaVersion: inspection.scoreFormulaVersion,
      areas: INSPECTION_AREAS.map((area) => {
        const item = inspection.items.find((entry) => entry.area === area);
        return {
          area,
          condition: item?.condition ?? null,
          score: item?.score ?? null,
          notes: item?.notes ?? null,
          photos: photos
            .filter((photo) => photo.area === area)
            .map((photo) => ({
              fileId: photo.fileId,
              mimeType: photo.mimeType,
            })),
        };
      }),
      amendments,
    };
  }

  async photoBytes(
    actor: Actor,
    fileId: string,
  ): Promise<{ body: Buffer; mimeType: string }> {
    const photo = await this.repo.findPhoto(fileId);
    if (!photo)
      throw new AppError(404, 'NOT_FOUND', 'The photo does not exist.');
    const inspection = await this.requireInspection(photo.inspectionId);
    await this.properties.get(actor, inspection.propertyId);
    if (photo.status !== 'AVAILABLE')
      throw new AppError(
        422,
        'FILE_NOT_AVAILABLE',
        'This photo is still being checked, or it was rejected.',
      );
    const body = await this.storage.get(photo.storageKey);
    const mimeType = detectImage(body)?.mime ?? 'application/octet-stream';
    return { body, mimeType };
  }

  // --- Internals -------------------------------------------------------------

  private async requireInspection(
    inspectionId: string,
  ): Promise<InspectionView> {
    const inspection = await this.repo.findInspection(inspectionId);
    if (!inspection)
      throw new AppError(
        404,
        'INSPECTION_NOT_FOUND',
        'The inspection does not exist.',
      );
    return inspection;
  }

  /** Mutations on an inspection belong to its inspector. Everyone else gets not-found or forbidden. */
  private async requireInspector(
    actor: Actor,
    inspectionId: string,
  ): Promise<InspectionView> {
    const inspection = await this.requireInspection(inspectionId);
    await this.properties.get(actor, inspection.propertyId);
    if (inspection.inspectorUserId !== actor.userId) {
      throw new AppError(
        403,
        'ROLE_NOT_ALLOWED',
        'Only the inspector assigned to this inspection can change it.',
      );
    }
    return inspection;
  }

  private requireVersion(inspection: InspectionView, version: number): void {
    if (inspection.version !== version) {
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'This inspection changed since you loaded it. Reload and try again.',
      );
    }
  }

  private async moveOrConflict(
    input: Parameters<InspectionRepository['transition']>[0],
  ): Promise<void> {
    const moved = await this.repo.transition(input);
    if (!moved)
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'This inspection changed since you loaded it. Reload and try again.',
      );
  }

  /** The inspection is the trigger. The property moves on only if it is still awaiting inspection. */
  private async markReadyForReview(
    propertyId: string,
    actorUserId: string,
  ): Promise<void> {
    const property = await this.propertyRepo.findProperty(propertyId);
    if (!property || property.status !== 'INSPECTION_PENDING') return;
    await this.propertyRepo.changeStatus({
      propertyId,
      expectedVersion: property.version,
      from: 'INSPECTION_PENDING',
      to: 'READY_FOR_REVIEW',
      previousStatus: null,
      reason: 'Initial inspection submitted',
      actorUserId,
      publishedAt: null,
    });
  }

  private async scan(
    fileId: string,
    buffer: Buffer,
    mimeType: string,
  ): Promise<void> {
    try {
      const verdict = await this.scanner.scan(buffer);
      if (verdict.status === 'CLEAN') {
        await this.repo.setPhotoScan(fileId, {
          status: 'AVAILABLE',
          scanStatus: 'CLEAN',
          mimeType,
        });
      } else {
        this.logger.warn(
          `Inspection photo ${fileId} was quarantined by the malware scanner.`,
        );
        await this.repo.setPhotoScan(fileId, {
          status: 'QUARANTINED',
          scanStatus: 'INFECTED',
          mimeType,
        });
      }
    } catch (error) {
      if (error instanceof ScannerUnavailableError) {
        this.logger.warn(
          `Inspection photo ${fileId} stays SCANNING: ${error.message}`,
        );
        return;
      }
      this.logger.error(
        `Scan of inspection photo ${fileId} failed: ${(error as Error).message}`,
      );
      await this.repo.setPhotoScan(fileId, {
        status: 'SCANNING',
        scanStatus: 'ERROR',
        mimeType,
      });
    }
  }
}

function requireArea(value: string): InspectionArea {
  if ((INSPECTION_AREAS as readonly string[]).includes(value))
    return value as InspectionArea;
  throw new AppError(400, 'VALIDATION_FAILED', 'Unknown inspection area.', [
    { field: 'area', message: 'Choose one of the eight areas.' },
  ]);
}

function requireCondition(value: string): Condition {
  if ((CONDITIONS as readonly string[]).includes(value))
    return value as Condition;
  throw new AppError(400, 'VALIDATION_FAILED', 'Choose a condition.', [
    { field: 'condition', message: 'Choose Good, Fair, Poor, or Damaged.' },
  ]);
}

function invalidState(status: string, action: string): AppError {
  return new AppError(
    409,
    'INVALID_INSPECTION_STATE',
    `An inspection in ${status.toLowerCase().replace(/_/g, ' ')} status cannot ${action}.`,
  );
}

function sanitise(name: string | undefined): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .replace(/[^A-Za-z0-9._ -]/g, '')
    .trim()
    .slice(0, 120);
  return cleaned.length > 0 ? cleaned : 'photo';
}
