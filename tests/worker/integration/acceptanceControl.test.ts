import { createExecutionContext, env } from 'cloudflare:test';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import worker from '../../../worker/index.js';
import type { Env } from '../../../worker/types.js';
import { applySchema, cleanDB } from './helpers.js';
import { deliverWelcomeEmail, shouldSendWelcomeEmail } from '../../../worker/welcomeEmail.js';
import type { HubSpotSubmission } from '../../../worker/hubspot.js';
import { resetExternalUrls } from '../../../worker/externalUrls.js';

afterAll(() => resetExternalUrls());

const TOKEN = 'acceptance-control-token-for-tests-0123456789';
const BASE = 'http://localhost/api/__acceptance/';

function call(bindings: Partial<Env>, path: string, init: RequestInit & { token?: string | null } = {}) {
  const headers = new Headers(init.headers);
  const token = init.token === undefined ? TOKEN : init.token;
  if (token) headers.set('X-Acceptance-Control-Token', token);
  const request = new Request(`${BASE}${path}`, { ...init, headers });
  return worker.fetch(request, { ...env, ...bindings } as Env, createExecutionContext());
}

const acceptance = { ENVIRONMENT: 'acceptance', ACCEPTANCE_CONTROL_TOKEN: TOKEN };

describe('acceptance control routes are inert outside acceptance', () => {
  beforeAll(() => applySchema(env));

  for (const ENVIRONMENT of ['production', 'preview', 'test', 'development']) {
    it(`${ENVIRONMENT}: not exposed even with a matching token`, async () => {
      const res = await call({ ENVIRONMENT, ACCEPTANCE_CONTROL_TOKEN: TOKEN }, 'health');
      expect(res.status).not.toBe(200);
      const reset = await call({ ENVIRONMENT, ACCEPTANCE_CONTROL_TOKEN: TOKEN }, 'reset', { method: 'POST' });
      expect(reset.status).not.toBe(200);
    });
  }

  it('acceptance: hidden without the token, with a wrong token, or with a short configured token', async () => {
    expect((await call(acceptance, 'health', { token: null })).status).not.toBe(200);
    expect((await call(acceptance, 'health', { token: 'x'.repeat(TOKEN.length) })).status).not.toBe(200);
    expect((await call({ ENVIRONMENT: 'acceptance', ACCEPTANCE_CONTROL_TOKEN: 'short' }, 'health', { token: 'short' })).status)
      .not.toBe(200);
  });
});

describe('acceptance control routes in acceptance', () => {
  beforeAll(() => applySchema(env));
  beforeEach(() => cleanDB(env));

  it('reports health with the configured stand-in bases', async () => {
    const res = await call({ ...acceptance, GITHUB_API_BASE: 'http://127.0.0.1:4500' }, 'health');
    expect(res.status).toBe(200);
    const body = await res.json<Record<string, unknown>>();
    expect(body.environment).toBe('acceptance');
    expect(body.github_api).toBe('http://127.0.0.1:4500');
  });

  it('creates personas whose sessions resolve with the requested role', async () => {
    const res = await call(acceptance, 'personas', {
      method: 'POST', body: JSON.stringify({ login: 'acc-admin', github_user_id: 9101, role: 'admin', github_token: 'fake' }),
    });
    expect(res.status).toBe(201);
    const persona = await res.json<{ session_id: string; gh_token_cookie: string | null }>();
    expect(persona.session_id).toMatch(/^[0-9a-f]{64}$/);
    expect(persona.gh_token_cookie).toBeTruthy();

    const me = await worker.fetch(new Request('http://localhost/api/auth/me', {
      headers: { Cookie: `__session=${persona.session_id}` },
    }), { ...env, ...acceptance } as Env, createExecutionContext());
    const meBody = await me.json<Record<string, unknown>>();
    expect(JSON.stringify(meBody)).toContain('acc-admin');
    expect(JSON.stringify(meBody)).toContain('admin');
  });

  it('rejects invalid persona input', async () => {
    const bad = await call(acceptance, 'personas', { method: 'POST', body: JSON.stringify({ login: '-bad', github_user_id: 1 }) });
    expect(bad.status).toBe(400);
    const role = await call(acceptance, 'personas', { method: 'POST', body: JSON.stringify({ login: 'ok', github_user_id: 1, role: 'owner' }) });
    expect(role.status).toBe(400);
  });

  it('reset deletes rows but keeps tables', async () => {
    await call(acceptance, 'personas', { method: 'POST', body: JSON.stringify({ login: 'acc-member', github_user_id: 9102 }) });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM user_sessions').first<{ n: number }>())?.n).toBe(1);
    const res = await call(acceptance, 'reset', { method: 'POST' });
    expect(res.status).toBe(200);
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM user_sessions').first<{ n: number }>())?.n).toBe(0);
  });
});

describe('welcome email capture mode', () => {
  const signup: HubSpotSubmission = {
    source: 'registration', email: 'Captured@oasis-test.internal', name: 'Test', github: '',
    role: 'validator', organization: '', submitted_at: '2026-10-01T12:00:00Z', welcome_environment: 'acceptance',
  };
  const fetcher = async (_input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === 'PATCH' ? Response.json({}) : Response.json({ properties: {} });

  beforeAll(() => applySchema(env));
  beforeEach(() => cleanDB(env));

  it('only applies in acceptance', () => {
    expect(shouldSendWelcomeEmail(signup, { ENVIRONMENT: 'acceptance', WELCOME_EMAIL_MODE: 'capture' })).toBe(true);
    expect(shouldSendWelcomeEmail({ ...signup, welcome_environment: 'production' },
      { ENVIRONMENT: 'production', WELCOME_EMAIL_MODE: 'capture' })).toBe(false);
    expect(shouldSendWelcomeEmail({ ...signup, welcome_environment: 'preview' },
      { ENVIRONMENT: 'preview', WELCOME_EMAIL_MODE: 'capture' })).toBe(false);
  });

  it('records the message instead of sending it', async () => {
    const bindings = { ...env, ...acceptance, HUBSPOT_TOKEN: 'fake', WELCOME_EMAIL_MODE: 'capture', WELCOME_EMAIL: undefined } as Env;
    await deliverWelcomeEmail(signup, bindings, fetcher, new Date('2026-10-02T00:00:00Z'));
    const row = await env.DB.prepare('SELECT recipient, environment FROM email_outbox_capture').first();
    expect(row).toEqual({ recipient: 'captured@oasis-test.internal', environment: 'acceptance' });
    const receipt = await env.DB.prepare('SELECT status FROM welcome_email_deliveries').first<{ status: string }>();
    expect(receipt?.status).toBe('tracked');

    const res = await call(acceptance, 'emails');
    const body = await res.json<{ emails: unknown[] }>();
    expect(body.emails).toHaveLength(1);
  });
});
