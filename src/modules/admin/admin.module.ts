import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PgAdminRepository } from './infrastructure/pg-admin.repository.js';
import { AdminController } from './http/admin.controller.js';
import { InvitationsController } from './http/invitations.controller.js';
import { ADMIN_REPOSITORY } from './ports/admin.repository.js';
import { AdminService } from './services/admin.service.js';

@Module({
  imports: [AuthModule],
  controllers: [AdminController, InvitationsController],
  providers: [
    PgAdminRepository,
    { provide: ADMIN_REPOSITORY, useExisting: PgAdminRepository },
    AdminService,
  ],
})
export class AdminModule {}
