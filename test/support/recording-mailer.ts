import type {
  AuthMailMessage,
  Mailer,
} from '../../src/modules/auth/ports/mailer.port.js';

/** Records outbound mail so tests can read verification and reset links. */
export class RecordingMailer implements Mailer {
  readonly verifications: AuthMailMessage[] = [];
  readonly resets: AuthMailMessage[] = [];

  async sendEmailVerification(message: AuthMailMessage): Promise<void> {
    this.verifications.push(message);
  }

  async sendPasswordReset(message: AuthMailMessage): Promise<void> {
    this.resets.push(message);
  }

  readonly invitations: AuthMailMessage[] = [];

  async sendInvitation(message: AuthMailMessage): Promise<void> {
    this.invitations.push(message);
  }

  /** The token from the most recent message of the given kind. */
  lastToken(kind: 'verify' | 'reset' | 'invite'): string {
    const list =
      kind === 'verify'
        ? this.verifications
        : kind === 'reset'
          ? this.resets
          : this.invitations;
    const message = list[list.length - 1];
    if (!message) throw new Error(`No ${kind} mail was recorded`);
    return new URL(message.link).searchParams.get('token') ?? '';
  }
}
