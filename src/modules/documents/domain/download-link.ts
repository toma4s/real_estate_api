import { createHmac, timingSafeEqual } from 'node:crypto';

export interface DownloadClaims {
  /** The file the link opens. */
  fileId: string;
  /** The user the link was issued to. Kept for the audit trail. */
  userId: string;
  /** Expiry as Unix seconds. */
  expiresAt: number;
}

const PURPOSE = 'document-download-link:v1';

/**
 * Signs a short-lived download claim with HMAC-SHA256. The key is the server secret and the
 * purpose label keeps this signature separate from other uses of the same secret.
 */
export function signDownloadLink(
  claims: DownloadClaims,
  secret: string,
): string {
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString(
    'base64url',
  );
  return `${payload}.${sign(payload, secret)}`;
}

/** Returns the claims when the signature is valid and the link has not expired, otherwise null. */
export function verifyDownloadLink(
  token: string,
  secret: string,
  nowSeconds: number,
): DownloadClaims | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, signature] = parts as [string, string];

  const expected = Buffer.from(sign(payload, secret), 'utf8');
  const given = Buffer.from(signature, 'utf8');
  if (expected.length !== given.length || !timingSafeEqual(expected, given))
    return null;

  let claims: DownloadClaims;
  try {
    claims = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as DownloadClaims;
  } catch {
    return null;
  }
  if (
    typeof claims.fileId !== 'string' ||
    typeof claims.userId !== 'string' ||
    typeof claims.expiresAt !== 'number'
  ) {
    return null;
  }
  return claims.expiresAt > nowSeconds ? claims : null;
}

function sign(payload: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(`${PURPOSE}|${payload}`, 'utf8')
    .digest('base64url');
}
