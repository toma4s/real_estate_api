import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { appConfig } from '../../../config/app.config.js';
import type { AppConfigType } from '../../../config/app.config.js';
import type { Role } from '../../../common/auth/roles.js';

export interface AccessTokenInput {
  userId: string;
  roles: Role[];
  tokenVersion: number;
  sessionId: string;
}

export interface AccessTokenClaims {
  userId: string;
  tokenVersion: number;
  sessionId: string;
}

export interface OpaqueToken {
  /** Sent to the client once. Never stored. */
  raw: string;
  /** SHA-256 of raw. The only form stored in the database. */
  hash: Buffer;
}

const ALGORITHM = 'ES256' as const;

@Injectable()
export class TokenService {
  constructor(
    @Inject(appConfig.KEY) private readonly config: AppConfigType,
    private readonly jwt: JwtService,
  ) {}

  async signAccessToken(
    input: AccessTokenInput,
  ): Promise<{ token: string; expiresIn: number }> {
    const expiresIn = this.config.auth.accessTokenTtlSeconds;
    const token = await this.jwt.signAsync(
      { roles: input.roles, tv: input.tokenVersion, sid: input.sessionId },
      {
        algorithm: ALGORITHM,
        privateKey: this.config.auth.jwtPrivateKey,
        subject: input.userId,
        issuer: this.config.auth.jwtIssuer,
        audience: this.config.auth.jwtAudience,
        expiresIn,
      },
    );
    return { token, expiresIn };
  }

  /** Verifies signature, algorithm, issuer, audience, and expiry. Throws on any failure. */
  async verifyAccessToken(token: string): Promise<AccessTokenClaims> {
    const payload = await this.jwt.verifyAsync<{
      sub?: unknown;
      tv?: unknown;
      sid?: unknown;
    }>(token, {
      publicKey: this.config.auth.jwtPublicKey,
      algorithms: [ALGORITHM],
      issuer: this.config.auth.jwtIssuer,
      audience: this.config.auth.jwtAudience,
    });
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.tv !== 'number' ||
      typeof payload.sid !== 'string'
    ) {
      throw new Error('Access token is missing required claims');
    }
    return {
      userId: payload.sub,
      tokenVersion: payload.tv,
      sessionId: payload.sid,
    };
  }

  createOpaqueToken(): OpaqueToken {
    const raw = randomBytes(32).toString('base64url');
    return { raw, hash: this.hashOpaqueToken(raw) };
  }

  hashOpaqueToken(raw: string): Buffer {
    return createHash('sha256').update(raw, 'utf8').digest();
  }

  /** Keyed hash of an email, stored in auth events so failures for unknown emails can be counted without storing the address. */
  hashIdentifier(email: string): Buffer {
    return createHmac('sha256', this.config.auth.hmacSecret)
      .update(email.toLowerCase(), 'utf8')
      .digest();
  }
}
