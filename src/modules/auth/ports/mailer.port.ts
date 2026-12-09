export interface AuthMailMessage {
  to: string;
  recipientName: string;
  /** Full link the recipient clicks. It contains a single-use token. */
  link: string;
}

/** Outbound email for authentication flows. Implementations must not log links in production. */
export interface Mailer {
  sendEmailVerification(message: AuthMailMessage): Promise<void>;
  sendPasswordReset(message: AuthMailMessage): Promise<void>;
  /** Invitation to an administrator-managed role. The link accepts the invitation once. */
  sendInvitation(message: AuthMailMessage): Promise<void>;
}
