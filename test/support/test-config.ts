import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { AppConfigType, parseAppConfig } from '../../src/config/app.config.js';

/** A valid, development-mode configuration with freshly generated ES256 keys. */
export function testAppConfig(
  overrides: Partial<NodeJS.ProcessEnv> = {},
): AppConfigType {
  const pair = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return parseAppConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://unused@localhost:5432/unused',
    JWT_PRIVATE_KEY: pair.privateKey,
    JWT_PUBLIC_KEY: pair.publicKey,
    AUTH_HMAC_SECRET: randomBytes(32).toString('hex'),
    FRONTEND_URL: 'http://localhost:5173',
    CORS_ORIGINS: 'http://localhost:5173',
    COOKIE_SECURE: 'false',
    ...overrides,
  } as NodeJS.ProcessEnv);
}
