import { Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { AUTH_POLICY } from '../auth.constants.js';

@Injectable()
export class PasswordService {
  /** A valid hash of a random value. Used to spend the same time on unknown emails. */
  private dummyHash: Promise<string> | undefined;

  hash(password: string): Promise<string> {
    return bcrypt.hash(password, AUTH_POLICY.bcryptCostFactor);
  }

  verify(password: string, hash: string): Promise<boolean> {
    return bcrypt.compare(password, hash);
  }

  /** Runs a full bcrypt comparison so that a missing account is not faster than a wrong password. */
  async spendEquivalentTime(password: string): Promise<void> {
    this.dummyHash ??= bcrypt.hash(
      randomBytes(32).toString('hex'),
      AUTH_POLICY.bcryptCostFactor,
    );
    await bcrypt.compare(password, await this.dummyHash);
  }
}
