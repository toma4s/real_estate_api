import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../../common/auth/decorators.js';
import { AcceptInvitationDto } from './dto/admin.dto.js';
import { AdminService } from '../services/admin.service.js';

/** Public: the invited person has no account yet. The token in the link is the credential. */
@Controller('auth/invitations')
export class InvitationsController {
  constructor(private readonly admin: AdminService) {}

  @Public()
  @Post(':token/accept')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async accept(
    @Param('token') token: string,
    @Body() body: AcceptInvitationDto,
  ): Promise<void> {
    await this.admin.acceptInvitation(token, body.fullName, body.password);
  }
}
