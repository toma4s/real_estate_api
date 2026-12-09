/** Maximum size of one image upload (US-039). */
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

export interface DetectedImage {
  mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/heic';
  extension: 'jpg' | 'png' | 'webp' | 'heic';
}

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const HEIC_BRANDS: ReadonlySet<string> = new Set([
  'heic',
  'heix',
  'heim',
  'heis',
  'mif1',
  'msf1',
]);

/**
 * Identifies the image format from its leading bytes. The client's Content-Type and file
 * name are never trusted. Returns null for anything that is not an accepted image.
 */
export function detectImage(buffer: Buffer): DetectedImage | null {
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return { mime: 'image/jpeg', extension: 'jpg' };
  }
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { mime: 'image/png', extension: 'png' };
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { mime: 'image/webp', extension: 'webp' };
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 4, 8) === 'ftyp' &&
    HEIC_BRANDS.has(buffer.toString('ascii', 8, 12))
  ) {
    return { mime: 'image/heic', extension: 'heic' };
  }
  return null;
}

/**
 * Keeps a readable name for display only. It is never used to build a storage path.
 * Path parts, control characters, and unusual symbols are removed.
 */
export function sanitizeFilename(name: string | undefined): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .replace(/[^A-Za-z0-9._ -]/g, '')
    .trim()
    .slice(0, 120);
  return cleaned.length > 0 ? cleaned : 'upload';
}
