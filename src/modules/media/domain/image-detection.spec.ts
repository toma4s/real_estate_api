import { describe, expect, it } from 'vitest';
import { detectImage, sanitizeFilename } from './image-detection.js';

const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(32, 1),
]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 1),
]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0, 0, 0, 0]),
  Buffer.from('WEBPVP8 '),
  Buffer.alloc(16),
]);
const HEIC = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from('ftypheic'),
  Buffer.alloc(16),
]);

describe('detectImage', () => {
  it('recognises JPEG, PNG, WebP, and HEIC from their leading bytes', () => {
    expect(detectImage(JPEG)).toEqual({ mime: 'image/jpeg', extension: 'jpg' });
    expect(detectImage(PNG)).toEqual({ mime: 'image/png', extension: 'png' });
    expect(detectImage(WEBP)).toEqual({
      mime: 'image/webp',
      extension: 'webp',
    });
    expect(detectImage(HEIC)).toEqual({
      mime: 'image/heic',
      extension: 'heic',
    });
  });

  it('rejects content that only claims to be an image', () => {
    expect(detectImage(Buffer.from('<script>alert(1)</script>'))).toBeNull();
    expect(detectImage(Buffer.from('%PDF-1.7 minimal'))).toBeNull();
    expect(detectImage(Buffer.alloc(0))).toBeNull();
    // A PNG signature cut short is not a PNG.
    expect(detectImage(Buffer.from([0x89, 0x50, 0x4e]))).toBeNull();
  });

  it('rejects an ftyp box whose brand is not an accepted image brand', () => {
    expect(
      detectImage(
        Buffer.concat([
          Buffer.alloc(4),
          Buffer.from('ftypmp42'),
          Buffer.alloc(8),
        ]),
      ),
    ).toBeNull();
  });
});

describe('sanitizeFilename', () => {
  it('keeps a readable name and removes path parts and unusual characters', () => {
    expect(sanitizeFilename('../../etc/living room<1>.jpg')).toBe(
      'living room1.jpg',
    );
    expect(sanitizeFilename('C:\\Users\\me\\kitchen.png')).toBe('kitchen.png');
  });

  it('falls back to a fixed name when nothing usable remains', () => {
    expect(sanitizeFilename(undefined)).toBe('upload');
    expect(sanitizeFilename('<<<>>>')).toBe('upload');
  });

  it('limits the length', () => {
    expect(sanitizeFilename('a'.repeat(300)).length).toBe(120);
  });
});
