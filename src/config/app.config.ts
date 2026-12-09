import { createPrivateKey, createPublicKey } from 'node:crypto';
import { registerAs } from '@nestjs/config';

export const NODE_ENVIRONMENTS = ['development', 'test', 'production'] as const;
export type NodeEnvironment = (typeof NODE_ENVIRONMENTS)[number];

export interface AppConfig {
  nodeEnv: NodeEnvironment;
  port: number;
  databaseUrl: string;
  corsOrigins: string[];
  frontendUrl: string;
  cookieSecure: boolean;
  trustProxyHops: number;
  mailDriver: 'log';
  storage: {
    /** Directory for uploaded files when the local storage adapter is used. */
    mediaDir: string;
  };
  /** ClamAV daemon used to scan uploads. Undefined means no scanner: uploads stay SCANNING. */
  clamav?: { host: string; port: number };
  auth: {
    jwtPrivateKey: string;
    jwtPublicKey: string;
    jwtIssuer: string;
    jwtAudience: string;
    accessTokenTtlSeconds: number;
    hmacSecret: string;
  };
}

export class ConfigValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid configuration:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigValidationError';
  }
}

/**
 * Reads and validates environment variables. Every problem is collected and
 * reported together, so a misconfigured deployment fails once, with a full list.
 */
export function parseAppConfig(env: NodeJS.ProcessEnv): AppConfig {
  const problems: string[] = [];

  const nodeEnvRaw = env.NODE_ENV ?? 'development';
  const nodeEnv = (NODE_ENVIRONMENTS as readonly string[]).includes(nodeEnvRaw)
    ? (nodeEnvRaw as NodeEnvironment)
    : undefined;
  if (!nodeEnv) {
    problems.push(`NODE_ENV must be one of ${NODE_ENVIRONMENTS.join(', ')}`);
  }

  const port = parseIntegerInRange(env.PORT ?? '3000', 1, 65535);
  if (port === undefined)
    problems.push('PORT must be an integer between 1 and 65535');

  const databaseUrl = env.DATABASE_URL ?? '';
  if (!/^postgres(ql)?:\/\/.+/.test(databaseUrl)) {
    problems.push(
      'DATABASE_URL must be a postgres:// or postgresql:// connection string',
    );
  }

  const corsOrigins = (env.CORS_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  for (const origin of corsOrigins) {
    if (!isAbsoluteOrigin(origin)) {
      problems.push(`CORS_ORIGINS contains an invalid origin: ${origin}`);
    }
  }

  const frontendUrl = env.FRONTEND_URL ?? 'http://localhost:5173';
  if (!isAbsoluteOrigin(frontendUrl)) {
    problems.push('FRONTEND_URL must be an absolute URL');
  }

  const cookieSecure = parseBoolean(env.COOKIE_SECURE ?? 'true');
  if (cookieSecure === undefined)
    problems.push('COOKIE_SECURE must be true or false');

  const trustProxyHops = parseIntegerInRange(
    env.TRUST_PROXY_HOPS ?? '0',
    0,
    10,
  );
  if (trustProxyHops === undefined)
    problems.push('TRUST_PROXY_HOPS must be an integer between 0 and 10');

  const mailDriver = env.MAIL_DRIVER ?? 'log';
  if (mailDriver !== 'log') {
    problems.push(
      'MAIL_DRIVER must be "log" (no other mail transport is implemented yet)',
    );
  }
  if (nodeEnv === 'production' && mailDriver === 'log') {
    problems.push(
      'MAIL_DRIVER=log cannot be used in production. Implement a production mail transport before deploying.',
    );
  }

  const clamavHost = (env.CLAMAV_HOST ?? '').trim();
  const clamavPort = parseIntegerInRange(env.CLAMAV_PORT ?? '3310', 1, 65535);
  if (clamavPort === undefined)
    problems.push('CLAMAV_PORT must be an integer between 1 and 65535');
  if (nodeEnv === 'production' && clamavHost === '') {
    problems.push(
      'CLAMAV_HOST is required in production. Uploads are never served without a malware scan.',
    );
  }

  const mediaDir = (env.MEDIA_STORAGE_DIR ?? './var/media').trim();
  if (mediaDir === '') problems.push('MEDIA_STORAGE_DIR must not be empty');

  const jwtPrivateKey = normalisePem(env.JWT_PRIVATE_KEY);
  const jwtPublicKey = normalisePem(env.JWT_PUBLIC_KEY);
  const keyProblem = checkEs256KeyPair(jwtPrivateKey, jwtPublicKey);
  if (keyProblem) problems.push(keyProblem);

  const accessTokenTtlSeconds = parseIntegerInRange(
    env.ACCESS_TOKEN_TTL_SECONDS ?? '900',
    60,
    3600,
  );
  if (accessTokenTtlSeconds === undefined) {
    problems.push(
      'ACCESS_TOKEN_TTL_SECONDS must be an integer between 60 and 3600',
    );
  }

  const hmacSecret = env.AUTH_HMAC_SECRET ?? '';
  if (hmacSecret.length < 32)
    problems.push('AUTH_HMAC_SECRET must be at least 32 characters');

  if (problems.length > 0 || nodeEnv === undefined) {
    throw new ConfigValidationError(problems);
  }

  return {
    nodeEnv,
    port: port as number,
    databaseUrl,
    corsOrigins,
    frontendUrl,
    cookieSecure: cookieSecure as boolean,
    trustProxyHops: trustProxyHops as number,
    mailDriver: 'log',
    storage: { mediaDir },
    clamav:
      clamavHost === ''
        ? undefined
        : { host: clamavHost, port: clamavPort as number },
    auth: {
      jwtPrivateKey,
      jwtPublicKey,
      jwtIssuer: env.JWT_ISSUER ?? 'rplmp-api',
      jwtAudience: env.JWT_AUDIENCE ?? 'rplmp-web',
      accessTokenTtlSeconds: accessTokenTtlSeconds as number,
      hmacSecret,
    },
  };
}

export const appConfig = registerAs('app', (): AppConfig =>
  parseAppConfig(process.env),
);

export type AppConfigType = ReturnType<typeof parseAppConfig>;

function parseIntegerInRange(
  raw: string,
  min: number,
  max: number,
): number | undefined {
  if (!/^\d+$/.test(raw)) return undefined;
  const value = Number(raw);
  return value >= min && value <= max ? value : undefined;
}

function parseBoolean(raw: string): boolean | undefined {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return undefined;
}

function isAbsoluteOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.origin === value.replace(/\/$/, '')
    );
  } catch {
    return false;
  }
}

function normalisePem(raw: string | undefined): string {
  // Environment systems often store multi-line keys with literal "\n" sequences.
  return (raw ?? '').replace(/\\n/g, '\n').trim();
}

function checkEs256KeyPair(
  privatePem: string,
  publicPem: string,
): string | undefined {
  if (
    !privatePem.includes('PRIVATE KEY') ||
    !publicPem.includes('PUBLIC KEY')
  ) {
    return 'JWT_PRIVATE_KEY and JWT_PUBLIC_KEY must be PEM encoded keys';
  }
  try {
    const priv = createPrivateKey(privatePem);
    const pub = createPublicKey(publicPem);
    if (priv.asymmetricKeyType !== 'ec' || pub.asymmetricKeyType !== 'ec') {
      return 'JWT keys must be EC keys (ES256)';
    }
    const curve = priv.asymmetricKeyDetails?.namedCurve;
    if (curve !== 'prime256v1') {
      return 'JWT keys must use the P-256 curve (ES256)';
    }
  } catch {
    return 'JWT_PRIVATE_KEY or JWT_PUBLIC_KEY could not be parsed';
  }
  return undefined;
}
