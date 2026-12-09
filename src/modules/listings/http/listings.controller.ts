import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../../../common/auth/decorators.js';
import { ListingsService } from '../services/listings.service.js';
import type { RawSearchQuery } from '../domain/search-params.js';

/**
 * Public routes. No sign-in is needed. Responses are safe to cache briefly and contain only
 * published information.
 */
@Controller('listings')
export class ListingsController {
  constructor(private readonly listings: ListingsService) {}

  @Public()
  @Get()
  async search(@Query() query: RawSearchQuery) {
    const result = await this.listings.search(query);
    return {
      items: result.items,
      total: result.total,
      limit: result.limit,
      offset: result.offset,
    };
  }

  @Public()
  @Get(':propertyId')
  detail(@Param('propertyId', ParseUUIDPipe) propertyId: string) {
    return this.listings.detail(propertyId);
  }

  @Public()
  @Get(':propertyId/media')
  async media(@Param('propertyId', ParseUUIDPipe) propertyId: string) {
    const items = await this.listings.media(propertyId);
    return items.map((item) => ({
      id: item.id,
      category: item.category,
      roomLabel: item.roomLabel,
      isCover: item.isCover,
      alt: altText(item.category, item.roomLabel),
      url: `/api/v1/listings/${propertyId}/media/${item.id}`,
    }));
  }

  @Public()
  @Get(':propertyId/media/:mediaId')
  async image(
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Param('mediaId', ParseUUIDPipe) mediaId: string,
    @Res() response: Response,
  ): Promise<void> {
    const image = await this.listings.image(propertyId, mediaId);
    response.setHeader('Content-Type', image.mimeType);
    response.setHeader('Cache-Control', 'public, max-age=300');
    response.end(image.body);
  }
}

/** Describes a photo for screen readers (US-051). The category and room are known; the content is not described. */
function altText(category: string, roomLabel: string | null): string {
  const kind = category.toLowerCase();
  return roomLabel ? `${kind} photo of ${roomLabel}` : `${kind} photo`;
}
