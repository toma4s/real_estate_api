import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ConfigValidationError, parseAppConfig } from './app.config.js';

function es256Pem(): { privateKey: string; publicKey: string } {
  const pair = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return { privateKey: pair.privateKey, publicKey: pair.publicKey };
}

function validEnv(
  overrides: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  const { privateKey, publicKey } = es256Pem();
  const env: Record<string, string | undefined> = {
    NODE_ENV: 'development',
    DATABASE_URL: 'postgres://app:secret@localhost:5432/rplmp',
    JWT_PRIVATE_KEY: privateKey,
    JWT_PUBLIC_KEY: publicKey,
    AUTH_HMAC_SECRET: randomBytes(32).toString('hex'),
    ...overrides,
  };
  return env as NodeJS.ProcessEnv;
}

function problemsFor(env: NodeJS.ProcessEnv): string[] {
  try {
    parseAppConfig(env);
    return [];
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigValidationError);
    return (error as ConfigValidationError).problems;
  }
}

describe('parseAppConfig', () => {
  it('accepts a complete development configuration and applies defaults', () => {
    const config = parseAppConfig(validEnv());

    expect(config.port).toBe(3000);
    expect(config.corsOrigins).toEqual(['http://localhost:5173']);
    expect(config.cookieSecure).toBe(true);
    expect(config.auth.accessTokenTtlSeconds).toBe(900);
    expect(config.auth.jwtIssuer).toBe('rplmp-api');
    expect(config.mailDriver).toBe('log');
  });

  it('reports every missing or invalid value at once', () => {
    const problems = problemsFor({
      NODE_ENV: 'staging',
      PORT: '99999',
    } as NodeJS.ProcessEnv);

    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('NODE_ENV'),
        expect.stringContaining('PORT'),
        expect.stringContaining('DATABASE_URL'),
        expect.stringContaining('JWT_PRIVATE_KEY'),
        expect.stringContaining('AUTH_HMAC_SECRET'),
      ]),
    );
  });

  it('requires a long HMAC secret', () => {
    const problems = problemsFor(validEnv({ AUTH_HMAC_SECRET: 'too-short' }));
    expect(problems).toContain(
      'AUTH_HMAC_SECRET must be at least 32 characters',
    );
  });

  it('refuses the log mail driver in production', () => {
    const problems = problemsFor(validEnv({ NODE_ENV: 'production' }));
    expect(problems.join('\n')).toContain(
      'MAIL_DRIVER=log cannot be used in production',
    );
  });

  it('rejects keys that are not ES256 (P-256) keys', () => {
    const rsa = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const problems = problemsFor(
      validEnv({
        JWT_PRIVATE_KEY: rsa.privateKey,
        JWT_PUBLIC_KEY: rsa.publicKey,
      }),
    );
    expect(problems).toContain('JWT keys must be EC keys (ES256)');
  });

  it('accepts keys stored with escaped newlines', () => {
    const { privateKey, publicKey } = es256Pem();
    const config = parseAppConfig(
      validEnv({
        JWT_PRIVATE_KEY: privateKey.replace(/\n/g, '\\n'),
        JWT_PUBLIC_KEY: publicKey.replace(/\n/g, '\\n'),
      }),
    );
    expect(config.auth.jwtPrivateKey).toContain('\n');
  });

  it('rejects an origin that is not absolute', () => {
    const problems = problemsFor(validEnv({ CORS_ORIGINS: 'localhost:5173' }));
    expect(problems.join('\n')).toContain(
      'CORS_ORIGINS contains an invalid origin',
    );
  });
});
