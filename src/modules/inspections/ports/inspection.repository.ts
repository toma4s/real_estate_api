import type {
  Condition,
  InspectionArea,
  InspectionStatus,
  SchedulableType,
} from '../domain/inspection-rules.js';

export interface ItemView {
  area: InspectionArea;
  condition: Condition | null;
  score: number | null;
  notes: string | null;
  ratedAt: string | null;
}

export interface InspectionView {
  id: string;
  inspectionCode: string;
  propertyId: string;
  inspectionType: SchedulableType;
  status: InspectionStatus;
  scheduledFor: string;
  inspectorUserId: string;
  inspectorName: string;
  reminderDueAt: string | null;
  startedAt: string | null;
  submittedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  overallScore: number | null;
  scoreFormulaVersion: number | null;
  version: number;
  items: ItemView[];
}

export interface PhotoView {
  fileId: string;
  area: InspectionArea;
  status: 'SCANNING' | 'AVAILABLE' | 'QUARANTINED' | 'DELETED';
  scanStatus: 'PENDING' | 'CLEAN' | 'INFECTED' | 'ERROR';
  mimeType: string | null;
  sizeBytes: number;
  createdAt: string;
}

export interface AmendmentView {
  id: string;
  itemArea: InspectionArea | null;
  amendedByUserId: string;
  amendedAt: string;
  reason: string;
  oldValues: unknown;
  newValues: unknown;
}

export interface OverdueView {
  propertyId: string;
  propertyName: string;
  propertyCode: string;
  intervalMonths: number;
  lastInspectionAt: string | null;
  agentUserId: string | null;
}

export interface NewInspection {
  id: string;
  code: string;
  propertyId: string;
  type: SchedulableType;
  scheduledFor: Date;
  inspectorUserId: string;
  reminderDueAt: Date;
}

export interface InspectionRepository {
  createInspection(input: NewInspection): Promise<void>;
  findInspection(inspectionId: string): Promise<InspectionView | null>;
  listForProperty(propertyId: string): Promise<InspectionView[]>;
  hasOpenInspection(propertyId: string): Promise<boolean>;
  /** Moves the inspection if it is in one of `from`, and only if the version still matches. */
  transition(input: {
    inspectionId: string;
    expectedVersion: number;
    from: InspectionStatus[];
    to: InspectionStatus;
    startedAt?: Date;
    submittedAt?: Date;
    cancelledAt?: Date;
    cancelReason?: string;
    overallScore?: number | null;
    scoreFormulaVersion?: number | null;
  }): Promise<boolean>;
  rateItem(input: {
    inspectionId: string;
    area: InspectionArea;
    condition: Condition;
    score: number;
    notes: string | null;
    ratedByUserId: string;
  }): Promise<void>;
  /** Writes the new overall score after an amendment changes an item. */
  setOverallScore(
    inspectionId: string,
    overallScore: number | null,
  ): Promise<void>;
  insertAmendment(input: {
    inspectionId: string;
    itemArea: InspectionArea | null;
    amendedByUserId: string;
    reason: string;
    oldValues: unknown;
    newValues: unknown;
  }): Promise<void>;
  listAmendments(inspectionId: string): Promise<AmendmentView[]>;
  insertPhoto(input: {
    fileId: string;
    inspectionId: string;
    area: InspectionArea;
    storageKey: string;
    originalFilename: string;
    mimeType: string;
    sizeBytes: number;
    sha256: Buffer;
    uploadedByUserId: string;
  }): Promise<void>;
  setPhotoScan(
    fileId: string,
    result: {
      status: 'SCANNING' | 'AVAILABLE' | 'QUARANTINED';
      scanStatus: 'PENDING' | 'CLEAN' | 'INFECTED' | 'ERROR';
      mimeType: string;
    },
  ): Promise<void>;
  listPhotos(inspectionId: string): Promise<PhotoView[]>;
  findPhoto(fileId: string): Promise<{
    storageKey: string;
    status: string;
    inspectionId: string;
  } | null>;
  listOverdue(agentUserId: string | null): Promise<OverdueView[]>;
}

export const INSPECTION_REPOSITORY = Symbol('INSPECTION_REPOSITORY');
