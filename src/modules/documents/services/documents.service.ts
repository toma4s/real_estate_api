import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { Actor } from '../../../common/auth/actor.js';
import { API_PREFIX } from '../../../common/http/configure-app.js';
import { AppError } from '../../../common/errors/app-error.js';
import { translateDatabaseError } from '../../../common/errors/database-errors.js';
import { appConfig } from '../../../config/app.config.js';
import type { AppConfigType } from '../../../config/app.config.js';
import { OBJECT_STORAGE } from '../../../common/storage/object-storage.port.js';
import type { ObjectStorage } from '../../../common/storage/object-storage.port.js';
import {
  ScannerUnavailableError,
  VIRUS_SCANNER,
} from '../../../common/security/virus-scanner.port.js';
import type { VirusScanner } from '../../../common/security/virus-scanner.port.js';
import { PropertiesService } from '../../properties/services/properties.service.js';
import {
  DOCUMENT_CATEGORIES,
  DOWNLOAD_LINK_SECONDS,
  MAX_DOCUMENT_BYTES,
  detectDocument,
} from '../domain/document-rules.js';
import type { DocumentCategory } from '../domain/document-rules.js';
import {
  signDownloadLink,
  verifyDownloadLink,
} from '../domain/download-link.js';
import { DOCUMENT_REPOSITORY } from '../ports/document.repository.js';
import type {
  DocumentRecord,
  DocumentRepository,
  DocumentView,
} from '../ports/document.repository.js';

/** Removed documents are kept this many days, then purged. The retention period is open (OD-10). */
export const DOCUMENT_RETENTION_DAYS = 90;

export interface UploadedDocument {
  buffer: Buffer;
  originalname?: string;
  size: number;
}

/**
 * Property documents: ownership, tax, and insurance records (US-042, US-043). Only the owner
 * and the assigned agent can see or change them. Everyone else gets not-found, and
 * administrators are not given a shortcut.
 */
@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  constructor(
    @Inject(DOCUMENT_REPOSITORY) private readonly repo: DocumentRepository,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(VIRUS_SCANNER) private readonly scanner: VirusScanner,
    @Inject(appConfig.KEY) private readonly config: AppConfigType,
    private readonly properties: PropertiesService,
  ) {}

  async list(actor: Actor, propertyId: string): Promise<DocumentView[]> {
    await this.requireAccess(actor, propertyId);
    return this.repo.listForProperty(propertyId);
  }

  async upload(
    actor: Actor,
    propertyId: string,
    file: UploadedDocument,
    category: DocumentCategory,
  ): Promise<DocumentView> {
    await this.requireAccess(actor, propertyId);
    if (file.size > MAX_DOCUMENT_BYTES) {
      throw new AppError(
        413,
        'PAYLOAD_TOO_LARGE',
        'Documents can be up to 20 MB.',
      );
    }
    if (!(DOCUMENT_CATEGORIES as readonly string[]).includes(category)) {
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        'Choose a document category.',
      );
    }
    const detected = detectDocument(file.buffer);
    if (!detected) {
      throw new AppError(
        422,
        'UNSUPPORTED_MEDIA_TYPE',
        'Upload a PDF, JPEG, or PNG document.',
        [{ field: 'file', message: 'The file is not a supported document.' }],
      );
    }

    const fileId = randomUUID();
    const storageKey = `documents/${propertyId}/${fileId}.${detected.extension}`;
    await this.storage.put(storageKey, file.buffer, detected.mime);
    try {
      await this.repo.insertUpload({
        fileId,
        propertyId,
        category,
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
    await this.repo.recordAccess(fileId, actor.userId, 'UPLOAD_COMPLETED');
    const saved = await this.repo.findDocument(fileId);
    if (!saved) throw new Error('Document disappeared after upload');
    return toPublic(saved);
  }

  /** A signed link that opens the file for a few minutes. Every issue is audited (US-043). */
  async issueDownloadLink(
    actor: Actor,
    fileId: string,
  ): Promise<{ url: string; expiresAt: string }> {
    const document = await this.requireDocument(fileId);
    await this.requireAccess(actor, document.propertyId);
    if (document.status !== 'AVAILABLE') {
      throw new AppError(
        422,
        'FILE_NOT_AVAILABLE',
        'This document is still being checked, or it was rejected.',
      );
    }
    const expiresAt = Math.floor(Date.now() / 1000) + DOWNLOAD_LINK_SECONDS;
    const token = signDownloadLink(
      { fileId, userId: actor.userId, expiresAt },
      this.config.auth.hmacSecret,
    );
    await this.repo.recordAccess(fileId, actor.userId, 'DOWNLOAD_URL_ISSUED');
    return {
      url: `/${API_PREFIX}/documents/content?token=${encodeURIComponent(token)}`,
      expiresAt: new Date(expiresAt * 1000).toISOString(),
    };
  }

  /** Serves the bytes for a valid, unexpired link. Anything else is not-found. */
  async content(
    token: string,
  ): Promise<{ body: Buffer; mimeType: string; filename: string }> {
    const claims = verifyDownloadLink(
      token,
      this.config.auth.hmacSecret,
      Math.floor(Date.now() / 1000),
    );
    if (!claims) throw notFound();
    const document = await this.repo.findDocument(claims.fileId);
    if (!document || document.status !== 'AVAILABLE') throw notFound();
    const body = await this.storage.get(document.storageKey);
    return {
      body,
      mimeType: document.mimeType ?? 'application/octet-stream',
      filename: document.originalFilename ?? 'document',
    };
  }

  async remove(actor: Actor, fileId: string): Promise<void> {
    const document = await this.requireDocument(fileId);
    await this.requireAccess(actor, document.propertyId);
    const purgeAfter = new Date(
      Date.now() + DOCUMENT_RETENTION_DAYS * 86_400_000,
    );
    await this.repo.softDelete(fileId, actor.userId, purgeAfter);
  }

  /** Owner or assigned agent only. Anyone else, administrators included, gets not-found. */
  private async requireAccess(actor: Actor, propertyId: string): Promise<void> {
    const property = await this.properties.get(actor, propertyId);
    const isOwner = property.ownerUserId === actor.userId;
    const isAssignedAgent = property.activeAgent?.userId === actor.userId;
    if (!isOwner && !isAssignedAgent) throw notFound();
  }

  private async requireDocument(fileId: string): Promise<DocumentRecord> {
    const document = await this.repo.findDocument(fileId);
    if (!document) throw notFound();
    return document;
  }

  /** Same scan rules as media: unavailable means SCANNING, and a verdict is recorded once. */
  private async scan(
    fileId: string,
    buffer: Buffer,
    mimeType: string,
  ): Promise<void> {
    try {
      const verdict = await this.scanner.scan(buffer);
      if (verdict.status === 'CLEAN') {
        await this.repo.setScanResult(fileId, {
          status: 'AVAILABLE',
          scanStatus: 'CLEAN',
          mimeType,
        });
      } else {
        this.logger.warn(
          `Document ${fileId} was quarantined by the malware scanner.`,
        );
        await this.repo.setScanResult(fileId, {
          status: 'QUARANTINED',
          scanStatus: 'INFECTED',
          mimeType,
        });
      }
    } catch (error) {
      if (error instanceof ScannerUnavailableError) {
        this.logger.warn(`Document ${fileId} stays SCANNING: ${error.message}`);
        return;
      }
      this.logger.error(
        `Scan of document ${fileId} failed: ${(error as Error).message}`,
      );
      await this.repo.setScanResult(fileId, {
        status: 'SCANNING',
        scanStatus: 'ERROR',
        mimeType,
      });
    }
  }
}

function notFound(): AppError {
  return new AppError(404, 'NOT_FOUND', 'The document does not exist.');
}

function sanitise(name: string | undefined): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .replace(/[^A-Za-z0-9._ -]/g, '')
    .trim()
    .slice(0, 120);
  return cleaned.length > 0 ? cleaned : 'document';
}

function toPublic(record: DocumentRecord): DocumentView {
  const { storageKey: _omitted, ...view } = record;
  return view;
}
