import { Inject, Injectable, Logger } from '@nestjs/common';
import { appConfig } from '../../../config/app.config.js';
import type { AppConfigType } from '../../../config/app.config.js';
import type { AuthMailMessage, Mailer } from '../ports/mailer.port.js';

/**
 * Development mail transport. It writes the message to the log instead of sending it.
 * Configuration refuses MAIL_DRIVER=log in production, so links never reach production logs.
 */
@Injectable()
export class LogMailer implements Mailer {
  private readonly logger = new Logger('DevelopmentMailer');

  constructor(@Inject(appConfig.KEY) private readonly config: AppConfigType) {}

  async sendEmailVerification(message: AuthMailMessage): Promise<void> {
    this.write('Email verification', message);
  }

  async sendPasswordReset(message: AuthMailMessage): Promise<void> {
    this.write('Password reset', message);
  }

  async sendInvitation(message: AuthMailMessage): Promise<void> {
    this.write('Invitation', message);
  }

  private write(subject: string, message: AuthMailMessage): void {
    if (this.config.nodeEnv === 'production') {
      throw new Error('LogMailer must not run in production');
    }
    this.logger.log(
      `${subject} for ${message.to}, not delivered (development): ${message.link}`,
    );
  }
}
