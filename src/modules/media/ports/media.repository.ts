export const MEDIA_CATEGORIES = ['EXTERIOR', 'INTERIOR', 'ROOM'] as const;
export type MediaCategory = (typeof MEDIA_CATEGORIES)[number];

/** Lifecycle of the stored file (architecture 8.2). A file is served only when AVAILABLE. */
export type FileStatus = 'SCANNING' | 'AVAILABLE' | 'QUARANTINED' | 'DELETED';
export type ScanStatus = 'PENDING' | 'CLEAN' | 'INFECTED' | 'ERROR';

export interface MediaView {
  id: string;
  propertyId: string;
  fileId: string;
  category: MediaCategory;
  roomLabel: string | null;
  sortOrder: number;
  isCover: boolean;
  status: FileStatus;
  scanStatus: ScanStatus;
  originalFilename: string | null;
  mimeType: string | null;
  sizeBytes: number;
  createdAt: string;
}

export interface NewMedia {
  mediaId: string;
  fileId: string;
  propertyId: string;
  category: MediaCategory;
  roomLabel: string | null;
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: Buffer;
  uploadedByUserId: string;
}

export interface MediaPatch {
  category?: MediaCategory;
  roomLabel?: string | null;
  sortOrder?: number;
  isCover?: boolean;
}

export interface MediaRepository {
  insertUpload(input: NewMedia): Promise<void>;
  setScanResult(
    fileId: string,
    result: {
      status: 'SCANNING' | 'AVAILABLE' | 'QUARANTINED';
      scanStatus: ScanStatus;
      mimeType: string;
    },
  ): Promise<void>;
  listMedia(propertyId: string): Promise<MediaView[]>;
  findMedia(propertyId: string, mediaId: string): Promise<MediaView | null>;
  updateMedia(
    propertyId: string,
    mediaId: string,
    patch: MediaPatch,
  ): Promise<MediaView | null>;
  softDeleteMedia(
    propertyId: string,
    mediaId: string,
    deletedByUserId: string,
    purgeAfter: Date,
  ): Promise<boolean>;
}

export const MEDIA_REPOSITORY = Symbol('MEDIA_REPOSITORY');
