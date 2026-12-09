import type {
  DocumentAccessAction,
  DocumentRecord,
  DocumentRepository,
  DocumentView,
  NewDocument,
} from '../../src/modules/documents/ports/document.repository.js';
import type { InMemoryStore } from './in-memory-store.js';

/** In-memory DocumentRepository over the shared store. Mirrors the SQL adapter's rules. */
export class InMemoryDocumentRepository implements DocumentRepository {
  constructor(private readonly store: InMemoryStore) {}

  async insertUpload(input: NewDocument): Promise<void> {
    this.store.documents.set(input.fileId, {
      id: input.fileId,
      propertyId: input.propertyId,
      category: input.category,
      originalFilename: input.originalFilename,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      status: 'SCANNING',
      scanStatus: 'PENDING',
      uploadedByUserId: input.uploadedByUserId,
      storageKey: input.storageKey,
      createdAt: new Date(),
      deleted: false,
    });
  }

  async setScanResult(
    fileId: string,
    result: {
      status: 'SCANNING' | 'AVAILABLE' | 'QUARANTINED';
      scanStatus: string;
      mimeType: string;
    },
  ): Promise<void> {
    const doc = this.store.documents.get(fileId);
    if (!doc || doc.status !== 'SCANNING') return;
    doc.status = result.status;
    doc.scanStatus = result.scanStatus;
    doc.mimeType = result.mimeType;
  }

  async listForProperty(propertyId: string): Promise<DocumentView[]> {
    return [...this.store.documents.values()]
      .filter((d) => d.propertyId === propertyId && !d.deleted)
      .map((d) => toView(d));
  }

  async findDocument(fileId: string): Promise<DocumentRecord | null> {
    const doc = this.store.documents.get(fileId);
    if (!doc || doc.deleted) return null;
    return { ...toView(doc), storageKey: doc.storageKey };
  }

  async softDelete(fileId: string, deletedByUserId: string): Promise<void> {
    const doc = this.store.documents.get(fileId);
    if (!doc) return;
    doc.deleted = true;
    doc.status = 'DELETED';
    this.store.accessLog.push({
      fileId,
      userId: deletedByUserId,
      action: 'DELETED',
    });
  }

  async recordAccess(
    fileId: string,
    userId: string,
    action: DocumentAccessAction,
  ): Promise<void> {
    this.store.accessLog.push({ fileId, userId, action });
  }
}

function toView(doc: {
  id: string;
  propertyId: string;
  category: string;
  originalFilename: string | null;
  mimeType: string | null;
  sizeBytes: number;
  status: string;
  scanStatus: string;
  uploadedByUserId: string;
  createdAt: Date;
}): DocumentView {
  return {
    id: doc.id,
    propertyId: doc.propertyId,
    category: doc.category as DocumentView['category'],
    originalFilename: doc.originalFilename,
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    status: doc.status as DocumentView['status'],
    scanStatus: doc.scanStatus as DocumentView['scanStatus'],
    uploadedByUserId: doc.uploadedByUserId,
    createdAt: doc.createdAt.toISOString(),
  };
}
