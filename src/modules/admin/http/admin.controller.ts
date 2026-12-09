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
} from '@nestjs/common';
import { CurrentActor, Roles } from '../../../common/auth/decorators.js';
import type { Actor } from '../../../common/auth/actor.js';
import { ROLES } from '../../../common/auth/roles.js';
import type { Role } from '../../../common/auth/roles.js';
import { AppError } from '../../../common/errors/app-error.js';
import { AdminService } from '../services/admin.service.js';
import {
  GrantRoleDto,
  InviteDto,
  ListUsersQuery,
  SetStatusDto,
} from './dto/admin.dto.js';

/** User management for administrators (PRD Module 1). Every route here is administrator-only. */
@Controller('admin')
@Roles('ADMIN')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('organizations')
  listOrganizations() {
    return this.admin.listOrganizations();
  }

  @Get('users')
  listUsers(@Query() query: ListUsersQuery) {
    return this.admin.listUsers({
      role: query.role,
      status: query.status,
      limit: query.limit,
      offset: query.offset,
    });
  }

  @Post('users/:userId/roles')
  @HttpCode(HttpStatus.NO_CONTENT)
  async grantRole(
    @CurrentActor() actor: Actor,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: GrantRoleDto,
  ): Promise<void> {
    await this.admin.grantRole(actor, userId, body.roleCode);
  }

  @Delete('users/:userId/roles/:roleCode')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeRole(
    @CurrentActor() actor: Actor,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('roleCode') roleCode: string,
  ): Promise<void> {
    await this.admin.revokeRole(actor, userId, requireRole(roleCode));
  }

  @Post('users/:userId/status')
  @HttpCode(HttpStatus.NO_CONTENT)
  async setStatus(
    @CurrentActor() actor: Actor,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: SetStatusDto,
  ): Promise<void> {
    await this.admin.setStatus(actor, userId, body.status);
  }

  @Post('invitations')
  @HttpCode(HttpStatus.CREATED)
  invite(@CurrentActor() actor: Actor, @Body() body: InviteDto) {
    return this.admin.invite(actor, body.email, body.roleCode);
  }
}

function requireRole(value: string): Role {
  if ((ROLES as readonly string[]).includes(value)) return value as Role;
  throw new AppError(400, 'VALIDATION_FAILED', 'Unknown role.', [
    { field: 'roleCode', message: 'Choose a known role.' },
  ]);
}
