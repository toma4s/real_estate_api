import { createConnection, type Socket } from 'node:net';
import type { ScanVerdict, VirusScanner } from './virus-scanner.port.js';
import { ScannerUnavailableError } from './virus-scanner.port.js';

const CHUNK_BYTES = 64 * 1024;
const TIMEOUT_MS = 60_000;
/** clamd's default StreamMaxLength is 25 MiB, so larger uploads are refused before scanning. */
export const CLAMAV_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Scans bytes with a clamd daemon over TCP using the INSTREAM command
 * (length-prefixed chunks, terminated by a zero-length chunk).
 */
export class ClamAvScanner implements VirusScanner {
  constructor(
    private readonly host: string,
    private readonly port: number,
  ) {}

  async scan(body: Buffer): Promise<ScanVerdict> {
    if (body.length > CLAMAV_MAX_BYTES) {
      throw new ScannerUnavailableError('File exceeds the scanner size limit');
    }
    const reply = await this.exchange(body);
    return parseReply(reply);
  }

  private exchange(body: Buffer): Promise<string> {
    return new Promise((resolvePromise, reject) => {
      const socket: Socket = createConnection({
        host: this.host,
        port: this.port,
      });
      const chunks: Buffer[] = [];
      let settled = false;

      const finish = (error: Error | null, text?: string): void => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (error) reject(error);
        else resolvePromise(text ?? '');
      };

      socket.setTimeout(TIMEOUT_MS, () =>
        finish(new ScannerUnavailableError('Malware scanner timed out')),
      );
      socket.on('error', (error) =>
        finish(
          new ScannerUnavailableError(
            `Malware scanner unreachable: ${error.message}`,
          ),
        ),
      );
      socket.on('data', (data: Buffer) => chunks.push(data));
      socket.on('end', () =>
        finish(null, Buffer.concat(chunks).toString('utf8')),
      );

      socket.on('connect', () => {
        socket.write(Buffer.from('zINSTREAM\0', 'ascii'));
        for (let offset = 0; offset < body.length; offset += CHUNK_BYTES) {
          const chunk = body.subarray(offset, offset + CHUNK_BYTES);
          const size = Buffer.alloc(4);
          size.writeUInt32BE(chunk.length, 0);
          socket.write(size);
          socket.write(chunk);
        }
        const terminator = Buffer.alloc(4);
        socket.write(terminator);
        socket.end();
      });
    });
  }
}

/** Parses a clamd reply such as "stream: OK" or "stream: Eicar-Test-Signature FOUND". */
export function parseReply(reply: string): ScanVerdict {
  const line = reply.replace(/\0/g, '').trim();
  if (/^stream: OK$/.test(line)) return { status: 'CLEAN' };
  const found = /^stream: (.+) FOUND$/.exec(line);
  if (found) return { status: 'INFECTED', signature: found[1] ?? 'unknown' };
  throw new ScannerUnavailableError(
    'Malware scanner returned an unexpected reply',
  );
}
