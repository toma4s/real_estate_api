import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ClamAvScanner, parseReply } from './clamav-scanner.js';
import { ScannerUnavailableError } from './virus-scanner.port.js';

/**
 * A minimal clamd stand-in. It reads one INSTREAM command, decodes the length-prefixed
 * chunks, and answers the way clamd does. This checks the wire protocol, not only the parser.
 */
function startFakeClamd(reply: (body: Buffer) => string): Promise<{
  server: Server;
  port: number;
  received: { body: Buffer; command: string };
}> {
  const received = { body: Buffer.alloc(0), command: '' };
  return new Promise((resolve) => {
    const server = createServer((socket) => {
      const parts: Buffer[] = [];
      socket.on('data', (data) => parts.push(data));
      socket.on('end', () => {
        const all = Buffer.concat(parts);
        const nul = all.indexOf(0);
        received.command = all.subarray(0, nul).toString('ascii');
        let offset = nul + 1;
        const chunks: Buffer[] = [];
        while (offset + 4 <= all.length) {
          const size = all.readUInt32BE(offset);
          offset += 4;
          if (size === 0) break;
          chunks.push(all.subarray(offset, offset + size));
          offset += size;
        }
        received.body = Buffer.concat(chunks);
        socket.end(`${reply(received.body)}\0`);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        port: (server.address() as AddressInfo).port,
        received,
      });
    });
  });
}

describe('parseReply', () => {
  it('maps the clamd verdicts', () => {
    expect(parseReply('stream: OK\0')).toEqual({ status: 'CLEAN' });
    expect(parseReply('stream: Eicar-Test-Signature FOUND\0')).toEqual({
      status: 'INFECTED',
      signature: 'Eicar-Test-Signature',
    });
  });

  it('treats anything else as unavailable, never as clean', () => {
    expect(() => parseReply('INSTREAM size limit exceeded. ERROR')).toThrow(
      ScannerUnavailableError,
    );
    expect(() => parseReply('')).toThrow(ScannerUnavailableError);
  });
});

describe('ClamAvScanner', () => {
  let fake:
    | {
        server: Server;
        port: number;
        received: { body: Buffer; command: string };
      }
    | undefined;

  beforeEach(() => {
    fake = undefined;
  });

  afterEach(async () => {
    if (fake)
      await new Promise<void>((resolve) => fake?.server.close(() => resolve()));
  });

  it('sends the INSTREAM command and the exact bytes, and reports a clean file', async () => {
    fake = await startFakeClamd(() => 'stream: OK');
    // Larger than one 64 KiB chunk, so the framing across chunks is exercised.
    const body = Buffer.alloc(150_000, 7);
    const verdict = await new ClamAvScanner('127.0.0.1', fake.port).scan(body);

    expect(verdict).toEqual({ status: 'CLEAN' });
    expect(fake.received.command).toBe('zINSTREAM');
    expect(fake.received.body.equals(body)).toBe(true);
  });

  it('reports an infected file with its signature', async () => {
    fake = await startFakeClamd(() => 'stream: Eicar-Test-Signature FOUND');
    const verdict = await new ClamAvScanner('127.0.0.1', fake.port).scan(
      Buffer.from('X5O!EICAR'),
    );
    expect(verdict).toEqual({
      status: 'INFECTED',
      signature: 'Eicar-Test-Signature',
    });
  });

  it('is unavailable when nothing is listening', async () => {
    const closed = await startFakeClamd(() => 'stream: OK');
    const port = closed.port;
    await new Promise<void>((resolve) => closed.server.close(() => resolve()));
    await expect(
      new ClamAvScanner('127.0.0.1', port).scan(Buffer.from('x')),
    ).rejects.toBeInstanceOf(ScannerUnavailableError);
  });
});
