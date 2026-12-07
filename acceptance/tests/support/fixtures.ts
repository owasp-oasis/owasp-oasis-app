// Shared fixtures for acceptance specs.
//
//   env        the environment state (URLs, tier)
//   control    the app's /api/__acceptance/* routes
//   github     the fake GitHub control API (writes, scenarios, failure injection)
//   as(name)   an API client signed in as a persona, with a GitHub token and CSRF
//   anon       an API client with CSRF but no session
//   signIn     puts a persona's session into the browser context
//
// An automatic guard fails any test during which the Worker tried to reach a
// host other than the fake (local tier), or called a GitHub route the fake does
// not implement.
import { randomBytes } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { test as base, expect, request, type APIRequestContext, type BrowserContext } from '@playwright/test';
import { AppControl, FakeGitHub, loadState, PERSONAS, type AcceptanceState, type PersonaName } from './environment';

export { expect, PERSONAS };

export interface Client {
  api: APIRequestContext;
  login: string | null;
  csrf: string;
  sessionId: string | null;
}

const hex = (bytes = 32) => randomBytes(bytes).toString('hex');

/** A short unique suffix for names created by a test. */
export const unique = (prefix = 'acc') => `${prefix}-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`;

function blockedCount(state: AcceptanceState): number {
  if (!state.outbound_blocked_log || !existsSync(state.outbound_blocked_log)) return 0;
  return readFileSync(state.outbound_blocked_log, 'utf8').split('\n').filter(Boolean).length;
}

interface Fixtures {
  control: AppControl;
  github: FakeGitHub;
  as: (name: PersonaName) => Promise<Client>;
  anon: Client;
  signIn: (name: PersonaName, context?: BrowserContext) => Promise<void>;
  sandboxGuard: void;
}

interface WorkerFixtures {
  env: AcceptanceState;
  controlApi: APIRequestContext;
}

export const test = base.extend<Fixtures, WorkerFixtures>({
  env: [async ({}, use) => { await use(loadState()); }, { scope: 'worker' }],
  controlApi: [async ({}, use) => {
    const api = await request.newContext();
    await use(api);
    await api.dispose();
  }, { scope: 'worker' }],

  baseURL: async ({ env }, use) => { await use(env.base_url); },
  control: async ({ controlApi, env }, use) => { await use(new AppControl(controlApi, env)); },
  github: async ({ controlApi, env }, use) => { await use(new FakeGitHub(controlApi, env)); },

  as: async ({ env, control, github }, use) => {
    const opened: APIRequestContext[] = [];
    await use(async (name) => {
      const persona = PERSONAS[name];
      const token = await github.token(persona.login);
      const session = await control.persona(persona, token);
      const csrf = hex();
      const cookies = [`__session=${session.session_id}`, `__csrf=${csrf}`];
      if (session.gh_token_cookie) cookies.push(`__gh_token=${session.gh_token_cookie}`);
      const api = await request.newContext({
        baseURL: env.base_url,
        extraHTTPHeaders: { cookie: cookies.join('; '), 'x-csrf-token': csrf },
      });
      opened.push(api);
      return { api, login: persona.login, csrf, sessionId: session.session_id };
    });
    await Promise.all(opened.map(api => api.dispose()));
  },

  anon: async ({ env }, use) => {
    const csrf = hex();
    const api = await request.newContext({ baseURL: env.base_url, extraHTTPHeaders: { cookie: `__csrf=${csrf}`, 'x-csrf-token': csrf } });
    await use({ api, login: null, csrf, sessionId: null });
    await api.dispose();
  },

  signIn: async ({ env, control, github, context }, use) => {
    await use(async (name, target = context) => {
      const persona = PERSONAS[name];
      const session = await control.persona(persona, await github.token(persona.login));
      const url = new URL(env.base_url);
      const secure = url.protocol === 'https:';
      const cookies = [{ name: '__session', value: session.session_id, domain: url.hostname, path: '/', httpOnly: true, secure, sameSite: 'Strict' as const }];
      if (session.gh_token_cookie) cookies.push({ name: '__gh_token', value: session.gh_token_cookie, domain: url.hostname, path: '/api', httpOnly: true, secure, sameSite: 'Strict' as const });
      await target.addCookies(cookies);
    });
  },

  sandboxGuard: [async ({ env, github }, use, testInfo) => {
    const blockedBefore = blockedCount(env);
    const unhandledBefore = (await github.writes(Number.MAX_SAFE_INTEGER)).unhandled.length;
    await use();
    if (testInfo.status !== testInfo.expectedStatus) return; // do not mask the real failure
    const blocked = blockedCount(env) - blockedBefore;
    const { unhandled } = await github.writes(Number.MAX_SAFE_INTEGER);
    expect(blocked, 'outbound requests to hosts other than the fake GitHub (see outbound-blocked.jsonl)').toBe(0);
    expect(unhandled.slice(unhandledBefore), 'GitHub routes the fake does not implement').toEqual([]);
  }, { auto: true }],
});

/** Poll until fn returns a truthy value. */
export async function eventually<T>(fn: () => Promise<T | null | undefined | false | 0 | ''>, { timeout = 20_000, interval = 500, message = 'condition' } = {}): Promise<T> {
  const deadline = Date.now() + timeout;
  do {
    const last = await fn();
    if (last) return last;
    await new Promise(done => setTimeout(done, interval));
  } while (Date.now() < deadline);
  throw new Error(`timed out waiting for ${message}`);
}

/** Skip in the cloud tier (for checks that are local-only, e.g. KV-heavy ones). */
export const localOnly = (env: AcceptanceState) => test.skip(env.tier !== 'local', 'local tier only');
