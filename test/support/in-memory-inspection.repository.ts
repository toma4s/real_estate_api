import type {
  Condition,
  InspectionArea,
  InspectionStatus,
  SchedulableType,
} from '../../src/modules/inspections/domain/inspection-rules.js';
import { INSPECTION_AREAS } from '../../src/modules/inspections/domain/inspection-rules.js';
import type {
  AmendmentView,
  InspectionRepository,
  InspectionView,
  NewInspection,
  OverdueView,
  PhotoView,
} from '../../src/modules/inspections/ports/inspection.repository.js';
import type { InMemoryStore, StoredInspection } from './in-memory-store.js';

/** In-memory InspectionRepository over the shared store. Mirrors the SQL adapter's rules. */
export class InMemoryInspectionRepository implements InspectionRepository {
  constructor(private readonly store: InMemoryStore) {}

  async createInspection(input: NewInspection): Promise<void> {
    const items = new Map<
      string,
      {
        condition: string | null;
        score: number | null;
        notes: string | null;
        ratedAt: Date | null;
      }
    >();
    for (const area of INSPECTION_AREAS) {
      items.set(area, {
        condition: null,
        score: null,
        notes: null,
        ratedAt: null,
      });
    }
    this.store.inspections.set(input.id, {
      id: input.id,
      code: input.code,
      propertyId: input.propertyId,
      type: input.type,
      status: 'SCHEDULED',
      scheduledFor: input.scheduledFor,
      inspectorUserId: input.inspectorUserId,
      reminderDueAt: input.reminderDueAt,
      startedAt: null,
      submittedAt: null,
      cancelledAt: null,
      cancelReason: null,
      overallScore: null,
      scoreFormulaVersion: null,
      version: 1,
      items,
    });
  }

  async findInspection(inspectionId: string): Promise<InspectionView | null> {
    const stored = this.store.inspections.get(inspectionId);
    return stored ? this.toView(stored) : null;
  }

  async listForProperty(propertyId: string): Promise<InspectionView[]> {
    return [...this.store.inspections.values()]
      .filter((inspection) => inspection.propertyId === propertyId)
      .sort((a, b) => b.scheduledFor.getTime() - a.scheduledFor.getTime())
      .map((inspection) => this.toView(inspection));
  }

  async hasOpenInspection(propertyId: string): Promise<boolean> {
    return [...this.store.inspections.values()].some(
      (inspection) =>
        inspection.propertyId === propertyId &&
        (inspection.status === 'SCHEDULED' ||
          inspection.status === 'IN_PROGRESS'),
    );
  }

  async transition(
    input: Parameters<InspectionRepository['transition']>[0],
  ): Promise<boolean> {
    const stored = this.store.inspections.get(input.inspectionId);
    if (
      !stored ||
      stored.version !== input.expectedVersion ||
      !input.from.includes(stored.status as InspectionStatus)
    ) {
      return false;
    }
    stored.status = input.to;
    stored.startedAt = input.startedAt ?? stored.startedAt;
    stored.submittedAt = input.submittedAt ?? stored.submittedAt;
    stored.cancelledAt = input.cancelledAt ?? stored.cancelledAt;
    stored.cancelReason = input.cancelReason ?? stored.cancelReason;
    if (input.overallScore !== undefined) {
      stored.overallScore = input.overallScore;
      stored.scoreFormulaVersion = input.scoreFormulaVersion ?? null;
    }
    stored.version += 1;
    return true;
  }

  async rateItem(
    input: Parameters<InspectionRepository['rateItem']>[0],
  ): Promise<void> {
    const stored = this.store.inspections.get(input.inspectionId);
    stored?.items.set(input.area, {
      condition: input.condition,
      score: input.score,
      notes: input.notes,
      ratedAt: new Date(),
    });
  }

  async setOverallScore(
    inspectionId: string,
    overallScore: number | null,
  ): Promise<void> {
    const stored = this.store.inspections.get(inspectionId);
    if (stored) {
      stored.overallScore = overallScore;
      stored.version += 1;
    }
  }

  async insertAmendment(
    input: Parameters<InspectionRepository['insertAmendment']>[0],
  ): Promise<void> {
    this.store.inspectionAmendments.push({
      inspectionId: input.inspectionId,
      itemArea: input.itemArea,
      amendedByUserId: input.amendedByUserId,
      amendedAt: new Date(),
      reason: input.reason,
      oldValues: input.oldValues,
      newValues: input.newValues,
    });
  }

  async listAmendments(inspectionId: string): Promise<AmendmentView[]> {
    return this.store.inspectionAmendments
      .filter((amendment) => amendment.inspectionId === inspectionId)
      .map((amendment, index) => ({
        id: `amendment-${index}`,
        itemArea: amendment.itemArea as InspectionArea | null,
        amendedByUserId: amendment.amendedByUserId,
        amendedAt: amendment.amendedAt.toISOString(),
        reason: amendment.reason,
        oldValues: amendment.oldValues,
        newValues: amendment.newValues,
      }));
  }

  async insertPhoto(
    input: Parameters<InspectionRepository['insertPhoto']>[0],
  ): Promise<void> {
    this.store.inspectionPhotos.set(input.fileId, {
      fileId: input.fileId,
      inspectionId: input.inspectionId,
      area: input.area,
      storageKey: input.storageKey,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      status: 'SCANNING',
      scanStatus: 'PENDING',
      createdAt: new Date(),
    });
  }

  async setPhotoScan(
    fileId: string,
    result: {
      status: 'SCANNING' | 'AVAILABLE' | 'QUARANTINED';
      scanStatus: 'PENDING' | 'CLEAN' | 'INFECTED' | 'ERROR';
      mimeType: string;
    },
  ): Promise<void> {
    const photo = this.store.inspectionPhotos.get(fileId);
    if (!photo || photo.status !== 'SCANNING') return;
    photo.status = result.status;
    photo.scanStatus = result.scanStatus;
    photo.mimeType = result.mimeType;
  }

  async listPhotos(inspectionId: string): Promise<PhotoView[]> {
    return [...this.store.inspectionPhotos.values()]
      .filter((photo) => photo.inspectionId === inspectionId)
      .map((photo) => ({
        fileId: photo.fileId,
        area: photo.area as InspectionArea,
        status: photo.status as PhotoView['status'],
        scanStatus: photo.scanStatus as PhotoView['scanStatus'],
        mimeType: photo.mimeType,
        sizeBytes: photo.sizeBytes,
        createdAt: photo.createdAt.toISOString(),
      }));
  }

  async findPhoto(fileId: string): Promise<{
    storageKey: string;
    status: string;
    inspectionId: string;
  } | null> {
    const photo = this.store.inspectionPhotos.get(fileId);
    return photo
      ? {
          storageKey: photo.storageKey,
          status: photo.status,
          inspectionId: photo.inspectionId,
        }
      : null;
  }

  async listOverdue(agentUserId: string | null): Promise<OverdueView[]> {
    const result: OverdueView[] = [];
    for (const stored of this.store.properties.values()) {
      const view = stored.view;
      if (stored.deleted || view.inspectionIntervalMonths === null) continue;
      if (
        !['READY_FOR_REVIEW', 'PUBLISHED', 'OCCUPIED', 'MAINTENANCE'].includes(
          view.status,
        )
      )
        continue;
      const assignment = this.store.assignments.find(
        (a) => a.propertyId === view.id && a.status === 'ACTIVE',
      );
      if (
        !assignment ||
        (agentUserId !== null && assignment.agentUserId !== agentUserId)
      )
        continue;
      const done = [...this.store.inspections.values()]
        .filter(
          (i) =>
            i.propertyId === view.id &&
            (i.type === 'INITIAL' || i.type === 'ROUTINE') &&
            (i.status === 'SUBMITTED' || i.status === 'COMPLETED'),
        )
        .map((i) => i.submittedAt?.getTime() ?? 0);
      const last = done.length > 0 ? Math.max(...done) : null;
      const due =
        last === null ||
        new Date(last).setMonth(
          new Date(last).getMonth() + view.inspectionIntervalMonths,
        ) < Date.now();
      if (!due) continue;
      result.push({
        propertyId: view.id,
        propertyName: view.name,
        propertyCode: view.propertyCode,
        intervalMonths: view.inspectionIntervalMonths,
        lastInspectionAt: last === null ? null : new Date(last).toISOString(),
        agentUserId: assignment.agentUserId,
      });
    }
    return result;
  }

  private toView(stored: StoredInspection): InspectionView {
    const items = INSPECTION_AREAS.map((area) => {
      const item = stored.items.get(area);
      return {
        area,
        condition: (item?.condition ?? null) as Condition | null,
        score: item?.score ?? null,
        notes: item?.notes ?? null,
        ratedAt: item?.ratedAt ? item.ratedAt.toISOString() : null,
      };
    });
    const inspector = this.store.users.get(stored.inspectorUserId);
    return {
      id: stored.id,
      inspectionCode: stored.code,
      propertyId: stored.propertyId,
      inspectionType: stored.type as SchedulableType,
      status: stored.status as InspectionStatus,
      scheduledFor: stored.scheduledFor.toISOString(),
      inspectorUserId: stored.inspectorUserId,
      inspectorName: inspector?.fullName ?? '',
      reminderDueAt: stored.reminderDueAt.toISOString(),
      startedAt: stored.startedAt ? stored.startedAt.toISOString() : null,
      submittedAt: stored.submittedAt ? stored.submittedAt.toISOString() : null,
      cancelledAt: stored.cancelledAt ? stored.cancelledAt.toISOString() : null,
      cancelReason: stored.cancelReason,
      overallScore: stored.overallScore,
      scoreFormulaVersion: stored.scoreFormulaVersion,
      version: stored.version,
      items,
    };
  }
}
