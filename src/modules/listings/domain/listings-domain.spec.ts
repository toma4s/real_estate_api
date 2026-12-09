import { describe, expect, it } from 'vitest';
import { stripImageMetadata } from './image-metadata.js';
import {
  boundingBox,
  parseSearch,
  SearchValidationError,
} from './search-params.js';

/** A JPEG segment: marker, two-byte length (which includes itself), then the payload. */
function segment(marker: number, payload: Buffer): Buffer {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2, 0);
  return Buffer.concat([Buffer.from([0xff, marker]), length, payload]);
}

function jpegWithMetadata(): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'binary')),
    segment(0xe1, Buffer.from('Exif\0\0GPSLatitude=10.1,76.3', 'latin1')),
    segment(0xed, Buffer.from('Photoshop 3.0 IPTC-secret', 'latin1')),
    segment(0xfe, Buffer.from('camera comment', 'latin1')),
    segment(0xdb, Buffer.from([0, 1, 2, 3])),
    Buffer.from([0xff, 0xda, 0x00, 0x02]),
    Buffer.from('pixel-data', 'latin1'),
    Buffer.from([0xff, 0xd9]),
  ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  return Buffer.concat([
    length,
    Buffer.from(type, 'ascii'),
    data,
    Buffer.alloc(4),
  ]);
}

function pngWithMetadata(): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', Buffer.alloc(13, 1)),
    pngChunk('tEXt', Buffer.from('GPS\0secret-location', 'latin1')),
    pngChunk('eXIf', Buffer.from('exif-block', 'latin1')),
    pngChunk('IDAT', Buffer.from('pixels', 'latin1')),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('stripImageMetadata', () => {
  it('removes EXIF, IPTC, and comment segments from a JPEG and keeps the image data', () => {
    const cleaned = stripImageMetadata(jpegWithMetadata(), 'image/jpeg');
    const text = cleaned.toString('latin1');
    expect(text).not.toContain('GPSLatitude');
    expect(text).not.toContain('IPTC-secret');
    expect(text).not.toContain('camera comment');
    expect(text).toContain('JFIF');
    expect(text).toContain('pixel-data');
    expect(
      cleaned.subarray(cleaned.length - 2).equals(Buffer.from([0xff, 0xd9])),
    ).toBe(true);
  });

  it('removes text and EXIF chunks from a PNG and keeps the image chunks', () => {
    const cleaned = stripImageMetadata(pngWithMetadata(), 'image/png');
    const text = cleaned.toString('latin1');
    expect(text).not.toContain('secret-location');
    expect(text).not.toContain('exif-block');
    expect(text).toContain('IHDR');
    expect(text).toContain('pixels');
    expect(text).toContain('IEND');
  });

  it('leaves a file it cannot read exactly as it is, rather than cutting it apart', () => {
    const broken = Buffer.from([0xff, 0xd8, 0x12, 0x34, 0x56]);
    expect(stripImageMetadata(broken, 'image/jpeg').equals(broken)).toBe(true);
  });

  it('refuses a format it has no stripper for', () => {
    expect(() => stripImageMetadata(Buffer.from('RIFF'), 'image/webp')).toThrow(
      /No metadata stripper/,
    );
  });
});

describe('parseSearch', () => {
  it('treats empty values as no filter, and applies the defaults', () => {
    const filters = parseSearch({ q: '  ', minRent: '' });
    expect(filters).toMatchObject({
      q: null,
      minRent: null,
      sort: 'newest',
      limit: 20,
      offset: 0,
      radiusKm: null,
    });
  });

  it('accepts the documented filters', () => {
    const filters = parseSearch({
      q: 'Kochi',
      propertyType: 'APARTMENT',
      minRent: '10000',
      maxRent: '25000.50',
      minBedrooms: '2',
      furnished: 'SEMI_FURNISHED',
      sort: 'rent_asc',
      limit: '10',
    });
    expect(filters).toMatchObject({
      q: 'Kochi',
      propertyType: 'APARTMENT',
      maxRent: '25000.50',
      minBedrooms: 2,
      sort: 'rent_asc',
      limit: 10,
    });
  });

  it('refuses values outside the documented choices, naming the field', () => {
    const expectField = (
      raw: Parameters<typeof parseSearch>[0],
      field: string,
    ) => {
      try {
        parseSearch(raw);
        throw new Error('expected a validation error');
      } catch (error) {
        expect(error).toBeInstanceOf(SearchValidationError);
        expect((error as SearchValidationError).field).toBe(field);
      }
    };
    expectField({ propertyType: 'CASTLE' }, 'propertyType');
    expectField({ minRent: '20k' }, 'minRent');
    expectField({ minRent: '30000', maxRent: '20000' }, 'maxRent');
    expectField({ limit: '500' }, 'limit');
    expectField({ sort: 'cheapest' }, 'sort');
    expectField({ availableBy: 'next month' }, 'availableBy');
  });

  it('needs a landmark for a radius search, and only offers 1, 2, 5, and 10 km', () => {
    expect(() => parseSearch({ radiusKm: '5' })).toThrow(SearchValidationError);
    expect(() =>
      parseSearch({ radiusKm: '3', latitude: '9.98', longitude: '76.3' }),
    ).toThrow(SearchValidationError);
    expect(
      parseSearch({ radiusKm: '5', latitude: '9.98', longitude: '76.3' })
        .radiusKm,
    ).toBe(5);
  });

  it('sorts by distance only when a radius search is set', () => {
    expect(() => parseSearch({ sort: 'distance' })).toThrow(
      SearchValidationError,
    );
  });
});

describe('boundingBox', () => {
  it('covers the radius around the point in every direction', () => {
    const box = boundingBox(9.98, 76.3, 5);
    expect(box.latMax - box.latMin).toBeCloseTo((5 * 2) / 110.574, 5);
    expect(box.lngMax - box.lngMin).toBeGreaterThan(box.latMax - box.latMin);
  });
});
