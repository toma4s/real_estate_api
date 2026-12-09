import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalObjectStorage } from './local-object-storage.js';

describe('LocalObjectStorage', () => {
  let root: string;
  let storage: LocalObjectStorage;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'rplmp-storage-'));
    storage = new LocalObjectStorage(root);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('writes and reads an object under the root', async () => {
    await storage.put(
      'properties/p1/file-1.jpg',
      Buffer.from('bytes'),
      'image/jpeg',
    );
    expect(
      (await readFile(join(root, 'properties', 'p1', 'file-1.jpg'))).toString(),
    ).toBe('bytes');
    expect((await storage.get('properties/p1/file-1.jpg')).toString()).toBe(
      'bytes',
    );
  });

  it('never overwrites an existing object', async () => {
    await storage.put('a/b.jpg', Buffer.from('first'), 'image/jpeg');
    await expect(
      storage.put('a/b.jpg', Buffer.from('second'), 'image/jpeg'),
    ).rejects.toThrow();
    expect((await storage.get('a/b.jpg')).toString()).toBe('first');
  });

  it('rejects keys that try to leave the root', async () => {
    await expect(
      storage.put('../escape.jpg', Buffer.from('x'), 'image/jpeg'),
    ).rejects.toThrow(/Unsafe/);
    await expect(
      storage.put('a/../../escape.jpg', Buffer.from('x'), 'image/jpeg'),
    ).rejects.toThrow(/Unsafe/);
    await expect(
      storage.put('/absolute.jpg', Buffer.from('x'), 'image/jpeg'),
    ).rejects.toThrow(/Unsafe/);
  });

  it('deletes an object and ignores a missing one', async () => {
    await storage.put('a/c.jpg', Buffer.from('x'), 'image/jpeg');
    await storage.delete('a/c.jpg');
    await expect(storage.get('a/c.jpg')).rejects.toThrow();
    await expect(storage.delete('a/c.jpg')).resolves.toBeUndefined();
  });
});
