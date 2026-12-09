import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { CurrentActor, Roles } from '../../../common/auth/decorators.js';
import type { Actor } from '../../../common/auth/actor.js';
import { AssignmentService } from '../services/assignment.service.js';
import { EndAssignmentDto, ManualAssignDto } from './dto/agent.dto.js';

/** Administrator tools for the assignment engine (PRD Module 3, US-026, US-029). */
@Controller('assignments')
@Roles('ADMIN')
export class AssignmentsController {
  constructor(private readonly assignments: AssignmentService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  assignManually(@CurrentActor() actor: Actor, @Body() body: ManualAssignDto) {
    return this.assignments.assignManually({
      propertyId: body.propertyId,
      agentUserId: body.agentUserId,
      reason: body.reason,
      actorUserId: actor.userId,
    });
  }

  @Get('unassigned')
  unassigned() {
    return this.assignments.listUnassigned();
  }

  @Get('decisions/:decisionId')
  decision(@Param('decisionId', ParseUUIDPipe) decisionId: string) {
    return this.assignments.getDecision(decisionId);
  }

  @Post(':assignmentId/end')
  endAssignment(
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @CurrentActor() actor: Actor,
    @Body() body: EndAssignmentDto,
  ) {
    return this.assignments.endAssignment({
      assignmentId,
      reason: body.reason,
      actorUserId: actor.userId,
    });
  }
}
