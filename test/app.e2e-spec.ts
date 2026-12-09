import request from 'supertest';
import { createTestHarness, TestHarness } from './support/test-app.js';

describe('AppController (e2e)', () => {
  let harness: TestHarness;

  beforeAll(async () => {
    harness = await createTestHarness();
  }, 180_000);

  afterAll(async () => {
    await harness.close();
  }, 60_000);

  it('/api/v1 (GET)', () => {
    return request(harness.app.getHttpServer())
      .get('/api/v1')
      .expect(200)
      .expect('Hello World!');
  });
});
