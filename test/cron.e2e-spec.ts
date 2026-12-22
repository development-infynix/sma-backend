import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, createTestContext, type TestContext } from './harness.js';

let ctx: TestContext;
const SECRET = 'test-cron-secret-0123456789';

beforeAll(async () => {
  process.env.CRON_SECRET = SECRET;
  ctx = await createTestContext();
});
afterAll(async () => {
  delete process.env.CRON_SECRET;
  await ctx?.close();
});

describe('The cron sweep', () => {
  const sweep = (authorization?: string) => {
    const call = ctx.http().get(`${API}/cron/sweep`);
    return authorization ? call.set('Authorization', authorization) : call;
  };

  it('runs both jobs for the secret only', async () => {
    await sweep().expect(401);
    await sweep('Bearer wrong').expect(401);
    const { data } = (await sweep(`Bearer ${SECRET}`).expect(200)).body;
    expect(data).toEqual({ tasksFailed: expect.any(Number), points: expect.any(Boolean) });
  });
});
