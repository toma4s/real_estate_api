import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import {
  CurrentActor,
  Public,
  Roles,
} from '../../../common/auth/decorators.js';
import type { Actor } from '../../../common/auth/actor.js';
import { AppError } from '../../../common/errors/app-error.js';
import { MAX_DOCUMENT_BYTES } from '../domain/document-rules.js';
import { DocumentsService } from '../services/documents.service.js';
import { UploadDocumentDto } from './dto/document.dto.js';

/** Upload and list documents on a property. Owner and assigned agent only, enforced in the service. */
@Controller('properties/:propertyId/documents')
@Roles('OWNER', 'AGENT')
export class PropertyDocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get()
  list(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
  ) {
    return this.documents.list(actor, propertyId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 },
    }),
  )
  upload(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: UploadDocumentDto,
  ) {
    if (!file) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Attach a document file.', [
        { field: 'file', message: 'Choose a document to upload.' },
      ]);
    }
    return this.documents.upload(
      actor,
      propertyId,
      { buffer: file.buffer, originalname: file.originalname, size: file.size },
      body.category,
    );
  }
}

/** Download links and deletion. The content route is public because the signed link is the credential. */
@Controller('documents')
export class DocumentLinksController {
  constructor(private readonly documents: DocumentsService) {}

  @Post(':fileId/download-url')
  @Roles('OWNER', 'AGENT')
  downloadUrl(
    @CurrentActor() actor: Actor,
    @Param('fileId', ParseUUIDPipe) fileId: string,
  ) {
    return this.documents.issueDownloadLink(actor, fileId);
  }

  @Delete(':fileId')
  @Roles('OWNER', 'AGENT')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @CurrentActor() actor: Actor,
    @Param('fileId', ParseUUIDPipe) fileId: string,
  ): Promise<void> {
    await this.documents.remove(actor, fileId);
  }

  @Public()
  @Get('content')
  async content(
    @Query('token') token: string | undefined,
    @Res() response: Response,
  ): Promise<void> {
    if (!token)
      throw new AppError(404, 'NOT_FOUND', 'The document does not exist.');
    const file = await this.documents.content(token);
    response.setHeader('Content-Type', file.mimeType);
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.filename.replace(/"/g, '')}"`,
    );
    response.setHeader('Cache-Control', 'private, no-store');
    response.end(file.body);
  }
}
