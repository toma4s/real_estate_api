import { IsIn } from 'class-validator';
import { DOCUMENT_CATEGORIES } from '../../domain/document-rules.js';
import type { DocumentCategory } from '../../domain/document-rules.js';

export class UploadDocumentDto {
  @IsIn(DOCUMENT_CATEGORIES)
  category!: DocumentCategory;
}
