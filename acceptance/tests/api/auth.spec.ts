import { expect, test } from '../support/fixtures';

/** Follow the real OAuth flow through the fake GitHub as `login`; returns the cookie header. */
async function oauthLogin(request: import('@playwright/test').APIRequestContext, baseURL: string, login: string) {
  const start = await request.get(`${baseURL}/api/auth/login`, { maxRedirects: 0 });
  expect(start.status()).toBe(302);
  const authorize = new URL(start.headers().location);
  authorize.searchParams.set('login_hint', login);
  const approved = await request.get(authorize.toString(), { maxRedirects: 0 });
  expect(approved.status()).toBe(302);
  const stateCookie = start.headersArray().filter(h => h.name.toLowerCase() === 'set-cookie').map(h => h.value.split(';')[0]).join('; ');
  const callback = await request.get(approved.headers().location, { maxRedirects: 0, headers: { cookie: stateCookie } });
  return { callback, authorize };
}

const cookieHeader = (res: import('@playwright/test').APIResponse) =>
  res.headersArray().filter(h => h.name.toLowerCase() === 'set-cookie').map(h => h.value.split(';')[0]).filter(c => /^__(session|gh_token)=./.test(c)).join('; ');

test.describe('authentication @smoke', () => {
  test('GitHub OAuth login creates a session with the persona role', async ({ playwright, env, github }) => {
    const request = await playwright.request.newContext();
    const since = await github.mark();
    const { callback, authorize } = await oauthLogin(request, env.base_url, 'acc-moderator');
    expect(authorize.origin).toBe(env.github_url);
    expect(callback.status()).toBe(302);
    expect(callback.headers().location).toMatch(/\/workspace\/fixes$/);
    const cookies = cookieHeader(callback);
    expect(cookies).toContain('__session=');
    expect(cookies).toContain('__gh_token=');

    const me = await (await request.get(`${env.base_url}/api/auth/me`, { headers: { cookie: cookies } })).json();
    expect(me.user).toMatchObject({ login: 'acc-moderator', role: 'moderator' });

    const { writes } = await github.writes(since);
    expect(writes.map(w => w.action)).toContain('oauth_token');
    await request.dispose();
  });

  test('a tampered OAuth state is rejected', async ({ playwright, env }) => {
    const request = await playwright.request.newContext();
    const start = await request.get(`${env.base_url}/api/auth/login`, { maxRedirects: 0 });
    const authorize = new URL(start.headers().location);
    authorize.searchParams.set('state', 'not-the-state-we-issued');
    const approved = await request.get(authorize.toString(), { maxRedirects: 0 });
    const callback = await request.get(approved.headers().location, { maxRedirects: 0 });
    expect(callback.status()).toBe(302);
    expect(callback.headers().location).toContain('auth_error=1');
    expect(cookieHeader(callback)).not.toContain('__session=');
    await request.dispose();
  });

  test('anonymous visitors are guests', async ({ request }) => {
    const me = await (await request.get('/api/auth/me')).json();
    expect(me).toMatchObject({ ok: true, user: null, role: 'guest' });
  });

  test('logout ends the session', async ({ as }) => {
    const member = await as('member');
    expect((await (await member.api.get('/api/auth/me')).json()).user.login).toBe('acc-member');
    const out = await member.api.post('/api/auth/logout');
    expect(out.status()).toBe(200);
    expect((await (await member.api.get('/api/auth/me')).json()).user).toBeNull();
  });
});
