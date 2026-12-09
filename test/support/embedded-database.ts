import EmbeddedPostgres from 'embedded-postgres';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';

export interface EmbeddedDatabase {
  connectionString: string;
  /** Stops the server and deletes its data directory. */
  stop(): Promise<void>;
}

const DB_USER = 'rplmp_test';
const DB_PASSWORD = 'rplmp_test_password';
const DB_NAME = 'rplmp_test';

/**
 * Starts a throwaway PostgreSQL server from the embedded binaries, creates a database,
 * and loads the identity fixture. Used by the integration tests so that the SQL in the
 * repositories runs against a real PostgreSQL, not a mock.
 */
export async function startEmbeddedDatabase(
  fixturePath: string,
): Promise<EmbeddedDatabase> {
  const port = await freePort();
  const dataDir = await mkdtemp(join(tmpdir(), 'rplmp-pg-'));
  const server = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: DB_USER,
    password: DB_PASSWORD,
    port,
    persistent: false,
    onLog: () => undefined,
    onError: () => undefined,
  });

  await server.initialise();
  await server.start();
  try {
    await server.createDatabase(DB_NAME);
    const client = new Client({
      host: '127.0.0.1',
      port,
      user: DB_USER,
      password: DB_PASSWORD,
      database: DB_NAME,
    });
    await client.connect();
    try {
      await client.query(await readFile(fixturePath, 'utf8'));
    } finally {
      await client.end();
    }
  } catch (error) {
    await server.stop();
    await rm(dataDir, { recursive: true, force: true });
    throw error;
  }

  return {
    connectionString: `postgres://${DB_USER}:${DB_PASSWORD}@127.0.0.1:${port}/${DB_NAME}`,
    stop: async () => {
      await server.stop();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      if (typeof address === 'object' && address) {
        const { port } = address;
        probe.close(() => resolve(port));
      } else {
        probe.close(() => reject(new Error('Could not allocate a port')));
      }
    });
  });
}
