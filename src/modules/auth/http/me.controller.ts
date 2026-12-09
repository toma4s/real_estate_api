import { Controller, Get } from '@nestjs/common';
import { CurrentActor } from '../../../common/auth/decorators.js';
import type { Actor } from '../../../common/auth/actor.js';
import { AuthService, CurrentUserProfile } from '../services/auth.service.js';

@Controller('me')
export class MeController {
  constructor(private readonly auth: AuthService) {}

  @Get()
  getCurrentUser(@CurrentActor() actor: Actor): Promise<CurrentUserProfile> {
    return this.auth.getCurrentUser(actor);
  }
}
