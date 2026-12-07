// End-to-end check of the local tier: the built Worker in Miniflare against the
// fake GitHub service. Needs `npm run build` first; skipped when the build is missing.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeEnvId } from './config.mjs';
import { blockedRequests, startLocal } from './local.mjs';
import { removeState } from './state.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const built = existsSync(resolve(root, 'dist-worker/index.js')) && existsSync(resolve(root, 'dist/index.html'));

describe('local tier', { skip: built ? false : 'run npm run build first' }, () => {
  const id = makeEnvId('localtest');
  let env;
  let state;
  const control = (path, body) => fetch(`${state.github_url}/__control/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-control-token': state.github_control_token, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }).then(r => r.json());

  before(async () => {
    env = await startLocal({ root, id });
    state = env.state;
  });
  after(async () => {
    await env?.stop();
    removeState(root, id);
  });

  test('serves the SPA and the seeded workspace', async () => {
    const page = await fetch(`${state.base_url}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<div id="root">/);
    const repos = await (await fetch(`${state.base_url}/api/workspace/repos`)).text();
    assert.match(repos, /owasp-oasis\/flask/);
  });

  test('control routes need the per-run token', async () => {
    // Without the token the route is indistinguishable from any unknown /api path
    // (which this app answers with the SPA shell).
    const without = await fetch(`${state.base_url}/api/__acceptance/health`);
    const unknown = await fetch(`${state.base_url}/api/__no_such_route`);
    assert.equal(without.status, unknown.status);
    assert.equal(await without.text(), await unknown.text());
    const ok = await fetch(`${state.base_url}/api/__acceptance/health`, { headers: { 'x-acceptance-control-token': state.control_token } });
    assert.equal(ok.status, 200);
  });

  test('OAuth login through the fake GitHub gives an admin session', async () => {
    const login = await fetch(`${state.base_url}/api/auth/login`, { redirect: 'manual' });
    const authorize = new URL(login.headers.get('location'));
    assert.equal(authorize.origin, state.github_url);
    authorize.searchParams.set('login_hint', 'acc-admin');
    const approved = await fetch(authorize, { redirect: 'manual' });
    const callback = await fetch(approved.headers.get('location'), {
      redirect: 'manual', headers: { cookie: login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ') },
    });
    const jar = callback.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => /^__(session|gh_token)=/.test(c)).join('; ');
    assert.match(jar, /__session=/);
    const me = await (await fetch(`${state.base_url}/api/auth/me`, { headers: { cookie: jar } })).json();
    assert.match(JSON.stringify(me), /acc-admin/);
    assert.match(JSON.stringify(me), /admin/);
  });

  test('the canonical sync Workflow pulls a new upstream PR into D1', async () => {
    const added = await control('scenario', { op: 'add_pr', repo: 'flask', title: 'Local tier sync check CWE-79' });
    assert.ok(added.applied?.length, JSON.stringify(added));
    const run = await fetch(`${state.base_url}/api/admin/sync/canonical/run`, { method: 'POST', headers: { 'X-Admin-Secret': state.admin_secret } });
    assert.equal(run.status, 202, await run.clone().text());
    let found = false;
    for (let i = 0; i < 40 && !found; i += 1) {
      await new Promise(done => setTimeout(done, 500));
      found = (await (await fetch(`${state.base_url}/api/workspace/prs?repo=flask`)).text()).includes('Local tier sync check');
    }
    assert.ok(found, 'synced PR did not appear');
  });

  test('nothing left the sandbox and the fake saw no unknown routes', async () => {
    assert.deepEqual(await blockedRequests(state), []);
    assert.deepEqual((await control('writes')).unhandled, []);
  });
});
