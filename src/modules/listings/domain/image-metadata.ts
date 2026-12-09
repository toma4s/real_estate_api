/**
 * Removes location and camera metadata before an image is shown publicly (US-039). Pixels are
 * untouched. JPEG drops the EXIF and XMP segments (APP1), IPTC (APP13), and comments (COM).
 * PNG drops the text, EXIF, and time chunks. Anything unrecognised is kept, so a malformed file
 * fails safe rather than being cut apart.
 */
export function stripImageMetadata(buffer: Buffer, mime: string): Buffer {
  if (mime === 'image/jpeg') return stripJpeg(buffer);
  if (mime === 'image/png') return stripPng(buffer);
  throw new Error(`No metadata stripper for ${mime}`);
}

const JPEG_DROP_MARKERS = new Set([0xe1, 0xed, 0xfe]); // APP1, APP13, COM

function stripJpeg(buffer: Buffer): Buffer {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8)
    return buffer;
  const parts: Buffer[] = [buffer.subarray(0, 2)];
  let offset = 2;
  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) return buffer; // Not a marker: leave the file as it is.
    let marker = buffer[offset + 1];
    while (marker === 0xff && offset + 2 < buffer.length) {
      offset += 1;
      marker = buffer[offset + 1];
    }
    if (marker === undefined) return buffer;
    if (marker === 0xda) {
      // Start of scan: the entropy-coded image data runs to the end of the file. Copy it unchanged.
      parts.push(buffer.subarray(offset));
      return Buffer.concat(parts);
    }
    if (marker === 0xd9) {
      parts.push(buffer.subarray(offset));
      return Buffer.concat(parts);
    }
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      parts.push(buffer.subarray(offset, offset + 2));
      offset += 2;
      continue;
    }
    if (offset + 4 > buffer.length) return buffer;
    const length = buffer.readUInt16BE(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > buffer.length) return buffer;
    if (!JPEG_DROP_MARKERS.has(marker))
      parts.push(buffer.subarray(offset, end));
    offset = end;
  }
  return Buffer.concat(parts);
}

const PNG_SIGNATURE_LENGTH = 8;
const PNG_DROP_CHUNKS = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

function stripPng(buffer: Buffer): Buffer {
  if (buffer.length < PNG_SIGNATURE_LENGTH) return buffer;
  const parts: Buffer[] = [buffer.subarray(0, PNG_SIGNATURE_LENGTH)];
  let offset = PNG_SIGNATURE_LENGTH;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const end = offset + 12 + length; // length, type, data, CRC
    if (end > buffer.length) return buffer;
    if (!PNG_DROP_CHUNKS.has(type)) parts.push(buffer.subarray(offset, end));
    offset = end;
    if (type === 'IEND') break;
  }
  return Buffer.concat(parts);
}
