import { detectImage } from '../../media/domain/image-detection.js';

/** Property document categories (PRD Module 5.3, US-042). Retention categories in database/schema.sql. */
export const DOCUMENT_CATEGORIES = [
  'OWNERSHIP_PROOF',
  'TAX',
  'INSURANCE',
] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

/** Maximum size of one document upload (US-042). */
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;

/** A download link works for this long after it is issued (US-043). */
export const DOWNLOAD_LINK_SECONDS = 300;

export interface DetectedDocument {
  mime: 'application/pdf' | 'image/jpeg' | 'image/png';
  extension: 'pdf' | 'jpg' | 'png';
}

/**
 * Identifies a document by its bytes. Only PDF, JPEG, and PNG are accepted. The file name
 * and Content-Type from the client are never trusted.
 */
export function detectDocument(buffer: Buffer): DetectedDocument | null {
  if (buffer.length >= 5 && buffer.toString('ascii', 0, 5) === '%PDF-') {
    return { mime: 'application/pdf', extension: 'pdf' };
  }
  const image = detectImage(buffer);
  if (image && (image.mime === 'image/jpeg' || image.mime === 'image/png')) {
    return {
      mime: image.mime,
      extension: image.extension === 'jpg' ? 'jpg' : 'png',
    };
  }
  return null;
}
