import type { APIRequestContext } from '@playwright/test';
import { expect, eventually, test, unique } from '../support/fixtures';
import type { AcceptanceState } from '../support/environment';

async function runSync(request: APIRequestContext, env: AcceptanceState) {
  // A previous run may still be finishing; wait for the lock to clear.
  return eventually(async () => {
    const res = await request.post('/api/admin/sync/canonical/run', { headers: { 'X-Admin-Secret': env.admin_secret } });
    if (res.status() === 202) return res.json();
    expect(res.status()).toBe(409);
    expect((await res.json()).reason).toBe('already_running');
    return null;
  }, { timeout: 60_000, interval: 1000, message: 'canonical sync to start' });
}

const prs = async (request: APIRequestContext) =>
  (await (await request.get('/api/workspace/prs')).json()) as { id: number; repo_name: string; number: number; title: string; state: string; merged_upstream: number }[];

test.describe('canonical sync Workflow', () => {
  test.describe.configure({ timeout: 120_000 });

  test('a new PR on GitHub appears in the workspace after a sync @smoke', async ({ request, env, github }) => {
    const title = `Medium severity CWE-79 (XSS) in src/${unique('sync')}.js:1`;
    await github.scenario({ op: 'add_pr', repo: 'express', title });
    const run = await runSync(request, env);
    expect(run).toMatchObject({ started: true });
    const pr = await eventually(async () => (await prs(request)).find(p => p.title === title), { timeout: 90_000, message: 'synced PR' });
    expect(pr).toMatchObject({ repo_name: 'express', state: 'open' });
    const status = await (await request.get('/api/sync/status')).json();
    expect(status.overall.status).not.toBe('failed');
  });

  test('closing a PR on GitHub closes it in the workspace', async ({ request, env, github }) => {
    const title = `Low severity CWE-20 in src/${unique('close')}.py:3`;
    const added = await github.scenario({ op: 'add_pr', repo: 'fastapi', title });
    const number = added.applied[0].number;
    await runSync(request, env);
    await eventually(async () => (await prs(request)).find(p => p.title === title), { timeout: 90_000, message: 'synced PR' });
    await github.scenario({ op: 'update_pr', repo: 'fastapi', number, patch: { state: 'closed' } });
    await runSync(request, env);
    const closed = await eventually(async () => (await prs(request)).find(p => p.title === title && p.state === 'closed'), { timeout: 90_000, message: 'closed state' });
    expect(closed.number).toBe(number);
  });

  test('sync status reports runs and jobs', async ({ request }) => {
    const status = await (await request.get('/api/sync/status')).json();
    expect(status.observability_ready).toBe(true);
    expect(Array.isArray(status.jobs)).toBe(true);
    expect(status.overall).toHaveProperty('last_success_at');
  });
});
