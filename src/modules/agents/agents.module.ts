import { Module } from '@nestjs/common';
import {
  AGENT_PROFILE_REPOSITORY,
  ASSIGNMENT_REPOSITORY,
} from './ports/agent.repository.js';
import { PgAgentRepository } from './infrastructure/pg-agent.repository.js';
import { AgentsController } from './http/agents.controller.js';
import { AssignmentsController } from './http/assignments.controller.js';
import { AgentsService } from './services/agents.service.js';
import { AssignmentService } from './services/assignment.service.js';

@Module({
  controllers: [AgentsController, AssignmentsController],
  providers: [
    PgAgentRepository,
    { provide: AGENT_PROFILE_REPOSITORY, useExisting: PgAgentRepository },
    { provide: ASSIGNMENT_REPOSITORY, useExisting: PgAgentRepository },
    AgentsService,
    AssignmentService,
  ],
  exports: [AssignmentService],
})
export class AgentsModule {}
