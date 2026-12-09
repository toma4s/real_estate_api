import type { DocumentCategory } from '../domain/document-rules.js';

export type DocumentFileStatus =
  'SCANNING' | 'AVAILABLE' | 'QUARANTINED' | 'DELETED';
export type DocumentScanStatus = 'PENDING' | 'CLEAN' | 'INFECTED' | 'ERROR';
export type DocumentAccessAction =
  'DOWNLOAD_URL_ISSUED' | 'UPLOAD_COMPLETED' | 'DELETED';

export interface DocumentView {
  id: string;
  propertyId: string;
  category: DocumentCategory;
  originalFilename: string | null;
  mimeType: string | null;
  sizeBytes: number;
  status: DocumentFileStatus;
  scanStatus: DocumentScanStatus;
  uploadedByUserId: string;
  createdAt: string;
}

/** Internal view that includes the storage key. Never returned to clients. */
export interface DocumentRecord extends DocumentView {
  storageKey: string;
}

export interface NewDocument {
  fileId: string;
  propertyId: string;
  category: DocumentCategory;
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: Buffer;
  uploadedByUserId: string;
}

export interface DocumentRepository {
  insertUpload(input: NewDocument): Promise<void>;
  setScanResult(
    fileId: string,
    result: {
      status: 'SCANNING' | 'AVAILABLE' | 'QUARANTINED';
      scanStatus: DocumentScanStatus;
      mimeType: string;
    },
  ): Promise<void>;
  listForProperty(propertyId: string): Promise<DocumentView[]>;
  findDocument(fileId: string): Promise<DocumentRecord | null>;
  softDelete(
    fileId: string,
    deletedByUserId: string,
    purgeAfter: Date,
  ): Promise<void>;
  recordAccess(
    fileId: string,
    userId: string,
    action: DocumentAccessAction,
  ): Promise<void>;
}

export const DOCUMENT_REPOSITORY = Symbol('DOCUMENT_REPOSITORY');
