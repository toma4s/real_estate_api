import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Put,
  Query,
} from '@nestjs/common';
import { CurrentActor, Roles } from '../../../common/auth/decorators.js';
import type { Actor } from '../../../common/auth/actor.js';
import { AgentsService } from '../services/agents.service.js';
import {
  AgentAssignmentsQuery,
  ListAgentsQuery,
  ProvisionAgentDto,
  UpdateAgentDto,
} from './dto/agent.dto.js';

@Controller('agents')
export class AgentsController {
  constructor(private readonly agents: AgentsService) {}

  @Get()
  @Roles('AGENT', 'ADMIN')
  list(@Query() query: ListAgentsQuery) {
    return this.agents.list({ availability: query.availability });
  }

  @Get(':agentId')
  @Roles('AGENT', 'ADMIN')
  get(@Param('agentId', ParseUUIDPipe) agentId: string) {
    return this.agents.get(agentId);
  }

  @Patch(':agentId')
  @Roles('AGENT', 'ADMIN')
  update(
    @Param('agentId', ParseUUIDPipe) agentId: string,
    @CurrentActor() actor: Actor,
    @Body() body: UpdateAgentDto,
  ) {
    return this.agents.update(actor, agentId, body);
  }

  @Put(':agentId/profile')
  @Roles('ADMIN')
  provision(
    @Param('agentId', ParseUUIDPipe) agentId: string,
    @Body() body: ProvisionAgentDto,
  ) {
    return this.agents.provision(agentId, body);
  }

  @Get(':agentId/assignments')
  @Roles('AGENT', 'ADMIN')
  assignments(
    @Param('agentId', ParseUUIDPipe) agentId: string,
    @CurrentActor() actor: Actor,
    @Query() query: AgentAssignmentsQuery,
  ) {
    return this.agents.assignmentsFor(actor, agentId, query.status ?? 'ACTIVE');
  }
}
