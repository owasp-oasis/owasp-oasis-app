import { expect, test } from '../support/fixtures';

test.describe('environment smoke @smoke', () => {
  test('the acceptance environment is isolated and healthy', async ({ control, env }) => {
    const { status, body } = await control.health();
    expect(status).toBe(200);
    expect(body.environment).toBe('acceptance');
    expect(body.welcome_email_mode).toBe('capture');
    expect(body.github_api).toBe(env.github_url);
    expect(body.hubspot_api).toBe(`${env.github_url}/hubspot`);
    expect(body.migrations_table).toBe(true);
  });

  test('the SPA shell and the seeded workspace are served', async ({ request }) => {
    const home = await request.get('/');
    expect(home.status()).toBe(200);
    expect(await home.text()).toContain('<div id="root">');
    const repos = await (await request.get('/api/workspace/repos')).json();
    expect(repos.map((r: { full_name: string }) => r.full_name)).toEqual(
      expect.arrayContaining(['owasp-oasis/flask', 'owasp-oasis/react', 'owasp-oasis/express', 'owasp-oasis/fastapi']),
    );
    const prs = await (await request.get('/api/workspace/prs')).json();
    expect(prs.length).toBeGreaterThanOrEqual(20);
  });

  test('public counters and status respond', async ({ request }) => {
    const count = await (await request.get('/api/count')).json();
    expect(count.ok).toBe(true);
    expect(typeof count.count).toBe('number');
    const status = await request.get('/api/sync/status');
    expect(status.status()).toBe(200);
    expect(await status.json()).toHaveProperty('overall');
  });
});
