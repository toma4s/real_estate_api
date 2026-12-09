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
  Query,
} from '@nestjs/common';
import { CurrentActor, Roles } from '../../../common/auth/decorators.js';
import type { Actor } from '../../../common/auth/actor.js';
import { ApplicationsService } from '../services/applications.service.js';
import {
  CreateApplicationDto,
  DecisionDto,
  ListApplicationsQuery,
  ReplaceReferencesDto,
  ReviewDto,
  UpdateDetailsDto,
  VersionDto,
} from './dto/application.dto.js';

/**
 * Tenant applications. Each route names the roles that may call it. The service then checks
 * who may see the application and who owns the step, and hides what the caller may not see.
 */
@Controller('applications')
export class ApplicationsController {
  constructor(private readonly applications: ApplicationsService) {}

  @Post()
  @Roles('TENANT')
  @HttpCode(HttpStatus.CREATED)
  create(@CurrentActor() actor: Actor, @Body() body: CreateApplicationDto) {
    return this.applications.create(actor, body.propertyId);
  }

  @Get()
  @Roles('ADMIN', 'OWNER', 'AGENT', 'TENANT')
  list(@CurrentActor() actor: Actor, @Query() query: ListApplicationsQuery) {
    return this.applications.list(actor, {
      status: query.status,
      propertyId: query.propertyId,
    });
  }

  @Get(':applicationId')
  @Roles('ADMIN', 'OWNER', 'AGENT', 'TENANT')
  get(
    @CurrentActor() actor: Actor,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
  ) {
    return this.applications.get(actor, applicationId);
  }

  @Put(':applicationId/details')
  @Roles('TENANT')
  updateDetails(
    @CurrentActor() actor: Actor,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() body: UpdateDetailsDto,
  ) {
    return this.applications.updateDetails(actor, applicationId, {
      version: body.version,
      details: {
        desiredMoveIn: body.desiredMoveIn ?? null,
        monthlyIncome: body.monthlyIncome ?? null,
        incomeCurrency: body.incomeCurrency ?? null,
        employmentType: body.employmentType ?? null,
        employerName: body.employerName?.trim() || null,
      },
    });
  }

  @Put(':applicationId/references')
  @Roles('TENANT')
  replaceReferences(
    @CurrentActor() actor: Actor,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() body: ReplaceReferencesDto,
  ) {
    return this.applications.replaceReferences(actor, applicationId, {
      version: body.version,
      items: body.items.map((item) => ({
        fullName: item.fullName.trim(),
        relationship: item.relationship.trim(),
        phone: item.phone?.trim() || null,
        email: item.email?.trim() || null,
      })),
    });
  }

  @Post(':applicationId/submit')
  @Roles('TENANT')
  @HttpCode(HttpStatus.CREATED)
  submit(
    @CurrentActor() actor: Actor,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() body: VersionDto,
  ) {
    return this.applications.submit(actor, applicationId, body.version);
  }

  @Post(':applicationId/review')
  @Roles('AGENT')
  @HttpCode(HttpStatus.CREATED)
  review(
    @CurrentActor() actor: Actor,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() body: ReviewDto,
  ) {
    return this.applications.review(actor, applicationId, {
      version: body.version,
      recommendation: body.recommendation,
      notes: body.notes?.trim() || null,
    });
  }

  @Post(':applicationId/decision')
  @Roles('OWNER')
  @HttpCode(HttpStatus.CREATED)
  decide(
    @CurrentActor() actor: Actor,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
    @Body() body: DecisionDto,
  ) {
    return this.applications.decide(actor, applicationId, {
      version: body.version,
      decision: body.decision,
      reason: body.reason ?? null,
    });
  }
}
