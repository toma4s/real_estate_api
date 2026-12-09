import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { CurrentActor, Roles } from '../../../common/auth/decorators.js';
import type { Actor } from '../../../common/auth/actor.js';
import { AppError } from '../../../common/errors/app-error.js';
import { MAX_IMAGE_BYTES } from '../domain/image-detection.js';
import { MediaService } from '../services/media.service.js';
import { UpdateMediaDto, UploadMediaDto } from './dto/media.dto.js';

@Controller('properties/:propertyId/media')
@Roles('OWNER', 'AGENT', 'ADMIN')
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @Get()
  list(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
  ) {
    return this.media.list(actor, propertyId);
  }

  /** One image per request. The response shows the status, so the client can track scanning. */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
    }),
  )
  upload(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: UploadMediaDto,
  ) {
    if (!file) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Attach an image file.', [
        { field: 'file', message: 'Choose an image to upload.' },
      ]);
    }
    return this.media.upload(
      actor,
      propertyId,
      { buffer: file.buffer, originalname: file.originalname, size: file.size },
      { category: body.category, roomLabel: body.roomLabel ?? null },
    );
  }

  @Patch(':mediaId')
  update(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Param('mediaId', ParseUUIDPipe) mediaId: string,
    @Body() body: UpdateMediaDto,
  ) {
    return this.media.update(actor, propertyId, mediaId, {
      category: body.category,
      roomLabel: body.roomLabel,
      sortOrder: body.sortOrder,
      isCover: body.isCover,
    });
  }

  @Delete(':mediaId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Param('mediaId', ParseUUIDPipe) mediaId: string,
  ): Promise<void> {
    await this.media.remove(actor, propertyId, mediaId);
  }
}
