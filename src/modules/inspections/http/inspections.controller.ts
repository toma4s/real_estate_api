import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import { CurrentActor, Roles } from '../../../common/auth/decorators.js';
import type { Actor } from '../../../common/auth/actor.js';
import { AppError } from '../../../common/errors/app-error.js';
import { MAX_IMAGE_BYTES } from '../../media/domain/image-detection.js';
import { InspectionsService } from '../services/inspections.service.js';
import {
  AmendDto,
  CancelInspectionDto,
  RateAreaDto,
  ScheduleInspectionDto,
  UploadPhotoDto,
  VersionDto,
} from './dto/inspection.dto.js';

/** Scheduling and listing inspections on a property. The service decides who may do each action. */
@Controller('properties/:propertyId/inspections')
export class PropertyInspectionsController {
  constructor(private readonly inspections: InspectionsService) {}

  @Get()
  @Roles('ADMIN', 'OWNER', 'AGENT')
  list(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
  ) {
    return this.inspections.listForProperty(actor, propertyId);
  }

  @Post()
  @Roles('AGENT')
  @HttpCode(HttpStatus.CREATED)
  schedule(
    @CurrentActor() actor: Actor,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Body() body: ScheduleInspectionDto,
  ) {
    return this.inspections.schedule(actor, propertyId, {
      type: body.type,
      scheduledFor: new Date(body.scheduledFor),
    });
  }
}

/** Overdue routine inspections. Declared before the :inspectionId routes so "overdue" is not read as an ID. */
@Controller('inspections')
export class InspectionsController {
  constructor(private readonly inspections: InspectionsService) {}

  @Get('overdue')
  @Roles('ADMIN', 'AGENT')
  overdue(@CurrentActor() actor: Actor) {
    return this.inspections.overdue(actor);
  }

  @Get(':inspectionId')
  @Roles('ADMIN', 'OWNER', 'AGENT')
  get(
    @CurrentActor() actor: Actor,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
  ) {
    return this.inspections.get(actor, inspectionId);
  }

  @Post(':inspectionId/start')
  @Roles('AGENT')
  start(
    @CurrentActor() actor: Actor,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
    @Body() body: VersionDto,
  ) {
    return this.inspections.start(actor, inspectionId, body.version);
  }

  @Put(':inspectionId/items/:area')
  @Roles('AGENT')
  rate(
    @CurrentActor() actor: Actor,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
    @Param('area') area: string,
    @Body() body: RateAreaDto,
  ) {
    return this.inspections.rate(actor, inspectionId, area, {
      condition: body.condition,
      notes: body.notes ?? null,
    });
  }

  @Post(':inspectionId/items/:area/photos')
  @Roles('AGENT')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
    }),
  )
  uploadPhoto(
    @CurrentActor() actor: Actor,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
    @Param('area') area: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() _body: UploadPhotoDto,
  ) {
    if (!file) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Attach a photo.', [
        { field: 'file', message: 'Choose a photo to upload.' },
      ]);
    }
    return this.inspections.uploadPhoto(actor, inspectionId, area, {
      buffer: file.buffer,
      originalname: file.originalname,
      size: file.size,
    });
  }

  @Post(':inspectionId/submit')
  @Roles('AGENT')
  submit(
    @CurrentActor() actor: Actor,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
    @Body() body: VersionDto,
  ) {
    return this.inspections.submit(actor, inspectionId, body.version);
  }

  @Post(':inspectionId/cancel')
  @Roles('AGENT', 'ADMIN')
  cancel(
    @CurrentActor() actor: Actor,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
    @Body() body: CancelInspectionDto,
  ) {
    return this.inspections.cancel(
      actor,
      inspectionId,
      body.version,
      body.reason,
    );
  }

  @Get(':inspectionId/amendments')
  @Roles('ADMIN', 'OWNER', 'AGENT')
  amendments(
    @CurrentActor() actor: Actor,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
  ) {
    return this.inspections.amendments(actor, inspectionId);
  }

  @Post(':inspectionId/amendments')
  @Roles('AGENT', 'ADMIN')
  @HttpCode(HttpStatus.CREATED)
  amend(
    @CurrentActor() actor: Actor,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
    @Body() body: AmendDto,
  ) {
    return this.inspections.amend(actor, inspectionId, {
      area: body.area,
      condition: body.condition,
      notes: body.notes ?? null,
      reason: body.reason,
    });
  }

  @Get(':inspectionId/report')
  @Roles('ADMIN', 'OWNER', 'AGENT')
  report(
    @CurrentActor() actor: Actor,
    @Param('inspectionId', ParseUUIDPipe) inspectionId: string,
  ) {
    return this.inspections.report(actor, inspectionId);
  }
}

/** Serves one inspection photo to people who can see the inspection. Only scanned photos are served. */
@Controller('inspection-photos')
export class InspectionPhotosController {
  constructor(private readonly inspections: InspectionsService) {}

  @Get(':fileId')
  @Roles('ADMIN', 'OWNER', 'AGENT')
  async photo(
    @CurrentActor() actor: Actor,
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @Res() response: Response,
  ): Promise<void> {
    const photo = await this.inspections.photoBytes(actor, fileId);
    response.setHeader('Content-Type', photo.mimeType);
    response.setHeader('Cache-Control', 'private, no-store');
    response.end(photo.body);
  }
}
