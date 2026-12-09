import type { PropertyStatus } from '../../src/modules/properties/domain/property-status.js';
import type {
  PropertyType,
  PropertyView,
} from '../../src/modules/properties/domain/property.model.js';
import type {
  CityRef,
  StatusHistoryEntry,
} from '../../src/modules/properties/ports/property.repository.js';
import type {
  ActiveRule,
  AgentAvailability,
  AssignmentView,
  DecisionView,
} from '../../src/modules/agents/ports/agent.repository.js';
import type {
  FileStatus,
  MediaCategory,
  MediaView,
  ScanStatus,
} from '../../src/modules/media/ports/media.repository.js';

/**
 * One in-memory "database" shared by the in-memory repositories, so joins that the SQL
 * adapters perform (active agent, city region, media status) behave the same way.
 */
export interface StoredProfile {
  userId: string;
  organizationId: string;
  availability: AgentAvailability;
  capacityProperties: number;
  capacityTenants: number;
  homeCityId: string | null;
  isSupervisor: boolean;
  lastAssignedAt: Date | null;
  version: number;
  specialties: PropertyType[];
}

export interface StoredProperty {
  view: PropertyView;
  deleted: boolean;
}

export interface StoredAssignment {
  id: string;
  propertyId: string;
  agentUserId: string;
  status: 'ACTIVE' | 'ENDED';
  mode: 'AUTO' | 'MANUAL';
  decisionId: string | null;
  reason: string | null;
  startedAt: Date;
  endedAt: Date | null;
  endedReason: string | null;
}

export interface StoredDecision {
  id: string;
  propertyId: string;
  trigger: string;
  mode: 'AUTO' | 'MANUAL';
  ruleId: string | null;
  outcome: 'ASSIGNED' | 'UNASSIGNED';
  chosenAgentUserId: string | null;
  candidates: unknown;
  reason: string | null;
  decidedByUserId: string | null;
  decidedAt: Date;
  idempotencyKey: string;
}

export interface StoredFile {
  id: string;
  storageKey: string;
  status: FileStatus;
  scanStatus: ScanStatus;
  category: MediaCategory;
  originalFilename: string | null;
  mimeType: string | null;
  sizeBytes: number;
  deleted: boolean;
}

export interface StoredMedia {
  id: string;
  propertyId: string;
  fileId: string;
  category: MediaCategory;
  roomLabel: string | null;
  sortOrder: number;
  isCover: boolean;
  createdAt: Date;
  deleted: boolean;
}

export interface StoredInspectionItem {
  condition: string | null;
  score: number | null;
  notes: string | null;
  ratedAt: Date | null;
}

export interface StoredInspection {
  id: string;
  code: string;
  propertyId: string;
  type: string;
  status: string;
  scheduledFor: Date;
  inspectorUserId: string;
  reminderDueAt: Date;
  startedAt: Date | null;
  submittedAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  overallScore: number | null;
  scoreFormulaVersion: number | null;
  version: number;
  items: Map<string, StoredInspectionItem>;
}

export interface StoredInspectionPhoto {
  fileId: string;
  inspectionId: string;
  area: string;
  storageKey: string;
  mimeType: string | null;
  sizeBytes: number;
  status: string;
  scanStatus: string;
  createdAt: Date;
}

export interface StoredAmendment {
  inspectionId: string;
  itemArea: string | null;
  amendedByUserId: string;
  amendedAt: Date;
  reason: string;
  oldValues: unknown;
  newValues: unknown;
}

export interface StoredApplication {
  id: string;
  code: string;
  propertyId: string;
  tenantUserId: string;
  status: string;
  desiredMoveIn: string | null;
  monthlyIncome: string | null;
  incomeCurrency: string | null;
  employmentType: string | null;
  employerName: string | null;
  submittedAt: Date | null;
  reviewerUserId: string | null;
  agentRecommendation: string | null;
  agentRecommendationNotes: string | null;
  reviewedAt: Date | null;
  decidedByUserId: string | null;
  decidedAt: Date | null;
  decisionReason: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  references: {
    fullName: string;
    relationship: string;
    phone: string | null;
    email: string | null;
  }[];
  history: {
    fromStatus: string | null;
    toStatus: string;
    changedAt: Date;
    changedByUserId: string | null;
    reason: string | null;
  }[];
}

export class InMemoryStore {
  readonly cities = new Map<string, CityRef>();
  readonly users = new Map<string, { fullName: string; roles: Set<string> }>();
  readonly properties = new Map<string, StoredProperty>();
  readonly statusHistory: Array<StatusHistoryEntry & { propertyId: string }> =
    [];
  readonly profiles = new Map<string, StoredProfile>();
  readonly assignments: StoredAssignment[] = [];
  readonly decisions: StoredDecision[] = [];
  readonly files = new Map<string, StoredFile>();
  readonly media: StoredMedia[] = [];
  rule: ActiveRule | null = null;
  /** Property documents, keyed by file ID. */
  readonly documents = new Map<
    string,
    {
      id: string;
      propertyId: string;
      category: string;
      originalFilename: string | null;
      mimeType: string | null;
      sizeBytes: number;
      status: string;
      scanStatus: string;
      uploadedByUserId: string;
      storageKey: string;
      createdAt: Date;
      deleted: boolean;
    }
  >();
  /** Audit trail for document actions, as written to documents.file_access_log. */
  readonly inspections = new Map<string, StoredInspection>();
  readonly inspectionPhotos = new Map<string, StoredInspectionPhoto>();
  readonly inspectionAmendments: StoredAmendment[] = [];
  readonly applications = new Map<string, StoredApplication>();
  readonly accessLog: { fileId: string; userId: string; action: string }[] = [];

  /** Active agent for a property, the way the SQL lateral join resolves it. */
  activeAgentFor(
    propertyId: string,
  ): { userId: string; fullName: string } | null {
    const active = this.assignments.find(
      (a) => a.propertyId === propertyId && a.status === 'ACTIVE',
    );
    if (!active) return null;
    return {
      userId: active.agentUserId,
      fullName: this.users.get(active.agentUserId)?.fullName ?? '',
    };
  }

  /** Load of an agent: active assignments across all properties. */
  loadOf(agentUserId: string): number {
    return this.assignments.filter(
      (a) => a.agentUserId === agentUserId && a.status === 'ACTIVE',
    ).length;
  }

  toMediaView(row: StoredMedia): MediaView {
    const file = this.files.get(row.fileId);
    if (!file) throw new Error(`Missing file ${row.fileId}`);
    return {
      id: row.id,
      propertyId: row.propertyId,
      fileId: row.fileId,
      category: row.category,
      roomLabel: row.roomLabel,
      sortOrder: row.sortOrder,
      isCover: row.isCover,
      status: file.status,
      scanStatus: file.scanStatus,
      originalFilename: file.originalFilename,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      createdAt: row.createdAt.toISOString(),
    };
  }

  toAssignmentView(row: StoredAssignment): AssignmentView {
    return {
      id: row.id,
      propertyId: row.propertyId,
      propertyName: this.properties.get(row.propertyId)?.view.name ?? '',
      agentUserId: row.agentUserId,
      agentName: this.users.get(row.agentUserId)?.fullName ?? '',
      status: row.status,
      mode: row.mode,
      decisionId: row.decisionId,
      reason: row.reason,
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt ? row.endedAt.toISOString() : null,
      endedReason: row.endedReason,
    };
  }

  toDecisionView(row: StoredDecision): DecisionView {
    return {
      id: row.id,
      propertyId: row.propertyId,
      trigger: row.trigger,
      mode: row.mode,
      outcome: row.outcome,
      chosenAgentUserId: row.chosenAgentUserId,
      reason: row.reason,
      candidates: row.candidates,
      decidedByUserId: row.decidedByUserId,
      decidedAt: row.decidedAt.toISOString(),
    };
  }

  /** The property view with its active agent filled in, as the SQL read returns it. */
  propertyWithAgent(propertyId: string): PropertyView | null {
    const stored = this.properties.get(propertyId);
    if (!stored || stored.deleted) return null;
    return { ...stored.view, activeAgent: this.activeAgentFor(propertyId) };
  }

  propertyStatus(propertyId: string): PropertyStatus | undefined {
    return this.properties.get(propertyId)?.view.status;
  }
}
