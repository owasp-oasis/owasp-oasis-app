import { expect, localOnly, test, unique } from '../support/fixtures';

test.describe('security boundaries', () => {
  test('mutations require a matching CSRF token @smoke', async ({ request, as }) => {
    const member = await as('member');
    const noCsrf = { headers: { 'x-csrf-token': '' } };
    expect((await request.post('/api/register', { data: { name: 'No Csrf', email: `${unique('csrf')}@acceptance.invalid`, role: 'general' } })).status()).toBe(403);
    expect((await member.api.post('/api/teams', { ...noCsrf, data: { name: unique('csrf-team') } })).status()).toBe(403);
    expect((await member.api.post('/api/vote', { headers: { 'x-csrf-token': 'f'.repeat(64) }, data: { pr_id: 1, decision: 'accept' } })).status()).toBe(403);
  });

  test('acceptance control routes are invisible without the run token', async ({ request }) => {
    const unknown = await request.get('/api/__no_such_route');
    for (const path of ['/api/__acceptance/health', '/api/__acceptance/emails']) {
      const res = await request.get(path, { headers: { 'x-acceptance-control-token': 'x'.repeat(64) } });
      expect(res.status()).toBe(unknown.status());
      expect(await res.text()).toBe(await unknown.text());
    }
  });

  test('operator endpoints require the admin secret', async ({ request }) => {
    expect((await request.post('/api/admin/sync/canonical/run')).status()).toBe(401);
    expect((await request.post('/api/admin/sync/canonical/run', { headers: { 'X-Admin-Secret': 'wrong' } })).status()).toBe(401);
    expect((await request.get('/api/admin/run-cleanup')).status()).toBe(401);
  });

  test('admin pages require the admin role', async ({ request, as }) => {
    expect((await request.get('/api/admin/users')).status()).toBe(401);
    expect((await (await as('member')).api.get('/api/admin/users')).status()).toBe(403);
    expect((await (await as('moderator')).api.get('/api/admin/users')).status()).toBe(403);
    const admin = await (await as('admin')).api.get('/api/admin/users');
    expect(admin.status()).toBe(200);
    expect(await admin.json()).toHaveProperty('pagination');
  });

  test('public forms are rate limited per client', async ({ anon, env }) => {
    localOnly(env); // ~1000 KV writes: would exhaust the Workers Free KV quota in the cloud tier
    const ip = `198.51.100.${Math.floor(Math.random() * 250) + 1}`;
    const post = () => anon.api.post('/api/register', { headers: { 'cf-connecting-ip': ip }, data: {} });
    let status = 0;
    for (let i = 0; i < 1100 && status !== 429; i += 1) status = (await post()).status();
    expect(status).toBe(429);
    const other = await anon.api.post('/api/register', { headers: { 'cf-connecting-ip': '203.0.113.7' }, data: {} });
    expect(other.status()).toBe(400);
  });
});
