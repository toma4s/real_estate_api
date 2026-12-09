import { INestApplication, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/common/http/configure-app.js';
import { appConfig, AppConfigType } from '../../src/config/app.config.js';
import { MAILER } from '../../src/modules/auth/auth.constants.js';
import { OBJECT_STORAGE } from '../../src/common/storage/object-storage.port.js';
import { VIRUS_SCANNER } from '../../src/common/security/virus-scanner.port.js';
import {
  AGENT_PROFILE_REPOSITORY,
  ASSIGNMENT_REPOSITORY,
} from '../../src/modules/agents/ports/agent.repository.js';
import { MEDIA_REPOSITORY } from '../../src/modules/media/ports/media.repository.js';
import { PROPERTY_REPOSITORY } from '../../src/modules/properties/ports/property.repository.js';
import {
  EmbeddedDatabase,
  startEmbeddedDatabase,
} from './embedded-database.js';
import { InMemoryAgentRepository } from './in-memory-agent.repository.js';
import { InMemoryDocumentRepository } from './in-memory-document.repository.js';
import { DOCUMENT_REPOSITORY } from '../../src/modules/documents/ports/document.repository.js';
import { INSPECTION_REPOSITORY } from '../../src/modules/inspections/ports/inspection.repository.js';
import { InMemoryInspectionRepository } from './in-memory-inspection.repository.js';
import { LISTING_REPOSITORY } from '../../src/modules/listings/ports/listing.repository.js';
import { InMemoryListingRepository } from './in-memory-listing.repository.js';
import { APPLICATION_REPOSITORY } from '../../src/modules/applications/ports/application.repository.js';
import { InMemoryApplicationRepository } from './in-memory-application.repository.js';
import { InMemoryPropertyRepository } from './in-memory-property.repository.js';
import {
  FakeScanner,
  InMemoryMediaRepository,
  InMemoryObjectStorage,
} from './in-memory-media.repository.js';
import { InMemoryStore } from './in-memory-store.js';
import { RecordingMailer } from './recording-mailer.js';

export const TEST_ORIGIN = 'http://localhost:5173';

export { RecordingMailer } from './recording-mailer.js';

export interface TestHarness {
  app: INestApplication;
  mailer: RecordingMailer;
  /** Direct SQL access for seeding and for checks that the API cannot make. */
  sql: Pool;
  /** Present when the harness was created with inMemoryDomain: true. */
  domain?: InMemoryDomain;
  close(): Promise<void>;
}

export interface TestHarnessOptions {
  /** Extra controllers, used only by tests to probe guards on routes the product does not have. */
  extraControllers?: Type[];
  /**
   * Replaces the property, agent, and media persistence with in-memory adapters (see
   * test/support/in-memory-*.ts). Authentication still runs on the embedded PostgreSQL.
   */
  inMemoryDomain?: boolean;
}

export interface InMemoryDomain {
  store: InMemoryStore;
  scanner: FakeScanner;
  storage: InMemoryObjectStorage;
}

/**
 * Boots the real application (AppModule, the same HTTP setup as main.ts) against an
 * embedded PostgreSQL database. Only the outbound mailer is replaced.
 */
export async function createTestHarness(
  options: TestHarnessOptions = {},
): Promise<TestHarness> {
  const fixture = fileURLToPath(
    new URL('../fixtures/identity-schema.sql', import.meta.url),
  );
  const database: EmbeddedDatabase = await startEmbeddedDatabase(fixture);

  applyTestEnvironment(database.connectionString);

  const mailer = new RecordingMailer();
  let builder = Test.createTestingModule({
    imports: [AppModule],
    controllers: options.extraControllers ?? [],
  })
    .overrideProvider(MAILER)
    .useValue(mailer);

  let domain: InMemoryDomain | undefined;
  if (options.inMemoryDomain) {
    const store = new InMemoryStore();
    const scanner = new FakeScanner();
    const storage = new InMemoryObjectStorage();
    const agents = new InMemoryAgentRepository(store);
    domain = { store, scanner, storage };
    builder = builder
      .overrideProvider(PROPERTY_REPOSITORY)
      .useValue(new InMemoryPropertyRepository(store))
      .overrideProvider(AGENT_PROFILE_REPOSITORY)
      .useValue(agents)
      .overrideProvider(ASSIGNMENT_REPOSITORY)
      .useValue(agents)
      .overrideProvider(MEDIA_REPOSITORY)
      .useValue(new InMemoryMediaRepository(store))
      .overrideProvider(OBJECT_STORAGE)
      .useValue(storage)
      .overrideProvider(VIRUS_SCANNER)
      .useValue(scanner)
      .overrideProvider(DOCUMENT_REPOSITORY)
      .useValue(new InMemoryDocumentRepository(store))
      .overrideProvider(INSPECTION_REPOSITORY)
      .useValue(new InMemoryInspectionRepository(store))
      .overrideProvider(LISTING_REPOSITORY)
      .useValue(new InMemoryListingRepository(store))
      .overrideProvider(APPLICATION_REPOSITORY)
      .useValue(new InMemoryApplicationRepository(store));
  }

  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication();
  configureApp(app, app.get<AppConfigType>(appConfig.KEY));
  await app.init();

  const sql = new Pool({ connectionString: database.connectionString, max: 2 });

  return {
    app,
    mailer,
    sql,
    domain,
    close: async () => {
      // Each step runs even if an earlier one fails, so no PostgreSQL server is left behind.
      try {
        await sql.end();
      } finally {
        try {
          await app.close();
        } finally {
          await database.stop();
        }
      }
    },
  };
}

function applyTestEnvironment(connectionString: string): void {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: connectionString,
    JWT_PRIVATE_KEY: privateKey,
    JWT_PUBLIC_KEY: publicKey,
    AUTH_HMAC_SECRET: randomBytes(32).toString('hex'),
    FRONTEND_URL: TEST_ORIGIN,
    CORS_ORIGINS: TEST_ORIGIN,
    COOKIE_SECURE: 'false',
    MAIL_DRIVER: 'log',
    // Tests send X-Forwarded-For so each scenario gets its own rate-limit bucket.
    TRUST_PROXY_HOPS: '1',
  });
}
