import { JwtService } from '@nestjs/jwt';
import { describe, expect, it } from 'vitest';
import { testAppConfig } from '../../../../test/support/test-config.js';
import { TokenService } from './token.service.js';

describe('TokenService', () => {
  const config = testAppConfig();
  const tokens = new TokenService(config, new JwtService({}));

  it('round-trips an access token with the user, token version, and session', async () => {
    const { token, expiresIn } = await tokens.signAccessToken({
      userId: '6f1d1e3a-6d7a-4a52-9a8e-2b1f0c9d7e11',
      roles: ['OWNER'],
      tokenVersion: 3,
      sessionId: 'session-1',
    });

    expect(expiresIn).toBe(900);
    await expect(tokens.verifyAccessToken(token)).resolves.toEqual({
      userId: '6f1d1e3a-6d7a-4a52-9a8e-2b1f0c9d7e11',
      tokenVersion: 3,
      sessionId: 'session-1',
    });
  });

  it('rejects a token signed with a different key', async () => {
    const other = testAppConfig();
    const foreign = new TokenService(other, new JwtService({}));
    const { token } = await foreign.signAccessToken({
      userId: 'u1',
      roles: ['ADMIN'],
      tokenVersion: 0,
      sessionId: 's1',
    });

    await expect(tokens.verifyAccessToken(token)).rejects.toThrow();
  });

  it('rejects a token issued for another audience', async () => {
    const token = await new JwtService({}).signAsync(
      { tv: 0, sid: 's1' },
      {
        algorithm: 'ES256',
        privateKey: config.auth.jwtPrivateKey,
        subject: 'u1',
        issuer: config.auth.jwtIssuer,
        audience: 'some-other-client',
        expiresIn: 60,
      },
    );

    await expect(tokens.verifyAccessToken(token)).rejects.toThrow();
  });

  it('stores only the SHA-256 of an opaque token, never the token itself', () => {
    const opaque = tokens.createOpaqueToken();

    expect(opaque.raw).not.toContain(opaque.hash.toString('hex'));
    expect(opaque.hash).toHaveLength(32);
    expect(tokens.hashOpaqueToken(opaque.raw).equals(opaque.hash)).toBe(true);
  });

  it('keys identifier hashes so the same email yields the same value only with the secret', () => {
    const first = tokens.hashIdentifier('Owner@Example.invalid');
    expect(first.equals(tokens.hashIdentifier('owner@example.invalid'))).toBe(
      true,
    );

    const otherSecret = new TokenService(testAppConfig(), new JwtService({}));
    expect(
      first.equals(otherSecret.hashIdentifier('owner@example.invalid')),
    ).toBe(false);
  });
});
