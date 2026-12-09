import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { ObjectStorage } from './object-storage.port.js';

const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,511}$/;

/**
 * Filesystem adapter for development and single-host deployments. Files are written with
 * the `wx` flag, so an existing object is never overwritten. The S3-compatible adapter
 * replaces this in production (architecture OD-3).
 */
export class LocalObjectStorage implements ObjectStorage {
  private readonly root: string;

  constructor(rootDir: string) {
    this.root = resolve(rootDir);
  }

  async put(key: string, body: Buffer, _contentType?: string): Promise<void> {
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body, { flag: 'wx' });
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.pathFor(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }

  private pathFor(key: string): string {
    if (!SAFE_KEY.test(key) || key.includes('..')) {
      throw new Error(`Unsafe storage key rejected: ${key.length} characters`);
    }
    const path = resolve(join(this.root, ...key.split('/')));
    if (!path.startsWith(this.root + sep)) {
      throw new Error('Storage key escapes the storage root');
    }
    return path;
  }
}
