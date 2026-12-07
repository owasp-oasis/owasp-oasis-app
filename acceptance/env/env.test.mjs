// Tests for the acceptance environment lifecycle: names, safety rails, database
// bootstrap, and the cloud tier against a fake Cloudflare API (no network).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { dirname, resolve } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  appWranglerConfig, assertEnvId, createdAtFromName, fakeGitHubWranglerConfig, generateSecrets,
  makeEnvId, resourceNames, WORKFLOWS,
} from './config.mjs';
import { bootstrapSql, migrationNames, schemaStatements, seedSql } from './database.mjs';
import {
  assertAcceptanceName, assertCloudCredentials, assertSafeAppConfig, assertSafeFakeGitHubConfig,
  protectedResources, SafetyError,
} from './safety.mjs';
import { belongsToEnv, downCloud, janitor, readProtected, runWrangler, sortForDeletion, upCloud } from './cloud.mjs';
import { readState, removeState } from './state.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dataset = JSON.parse(await readFile(resolve(root, 'acceptance/fixtures/github/dataset.json'), 'utf8'));
const { unstable_readConfig } = await import('wrangler');
const production = unstable_readConfig({ config: resolve(root, 'wrangler.toml'), env: 'production' });
const preview = unstable_readConfig({ config: resolve(root, 'wrangler.toml') });
const protectedSet = protectedResources([preview, production]);
const PROD_D1 = production.d1_databases[0].database_id;
const PROD_KV = production.kv_namespaces[0].id;

const goodConfig = (overrides = {}) => appWranglerConfig({
  id: makeEnvId('pr1', Date.UTC(2026, 11, 1)), production, root,
  d1Id: '11111111-2222-4333-8444-555555555555', kvId: 'a'.repeat(32),
  baseUrl: 'https://oasis-acc-x.example.workers.dev', githubUrl: 'https://oasis-acc-x-github.example.workers.dev',
  ...overrides,
});

describe('environment ids and names', () => {
  test('ids carry their creation time and every resource name decodes it', () => {
    const now = Date.UTC(2026, 11, 6, 12, 0, 0);
    const id = makeEnvId('PR 170 / run#9', now);
    assert.match(id, /^pr-170-run-9-[0-9a-z]+$/);
    const names = resourceNames(id);
    for (const name of [names.worker, names.githubWorker, names.d1, names.kv, ...Object.values(names.workflows)]) {
      assert.ok(name.startsWith('oasis-acc-'), name);
      assert.ok(name.length <= 63, `${name} is too long`);
      assert.equal(createdAtFromName(name), now, name);
    }
  });

  test('labels that look like times do not confuse the age parser', () => {
    const now = Date.UTC(2026, 0, 2);
    assert.equal(createdAtFromName(resourceNames(makeEnvId('stable', now)).githubWorker), now);
    assert.equal(createdAtFromName('oasis-acc-handmade'), null);
    assert.equal(createdAtFromName('owasp-oasis'), null);
  });

  test('invalid ids are rejected', () => {
    for (const bad of ['', 'UPPER', 'a--b', '-a', 'a'.repeat(33), 'a_b', '../x']) assert.throws(() => assertEnvId(bad));
  });

  test('secrets are fresh per run', () => {
    const a = generateSecrets();
    const b = generateSecrets();
    for (const key of Object.keys(a)) {
      assert.notEqual(a[key], b[key], key);
      assert.ok(a[key].length >= 24, key);
    }
  });
});

describe('safety rails', () => {
  test('protected set covers both live Workers, the shared D1 and KV', () => {
    assert.ok(protectedSet.workers.has('owasp-oasis'));
    assert.ok(protectedSet.workers.has('owasp-oasis-app-preview'));
    assert.ok(protectedSet.d1Ids.has(PROD_D1));
    assert.ok(protectedSet.kvIds.has(PROD_KV));
    assert.ok(protectedSet.workflows.has('oasis-canonical-sync'));
  });

  test('a generated app config passes', () => {
    assert.doesNotThrow(() => assertSafeAppConfig(goodConfig(), protectedSet));
    assert.doesNotThrow(() => assertSafeFakeGitHubConfig(fakeGitHubWranglerConfig({ id: 'pr1-tabcdef', root }), protectedSet));
  });

  const mutations = {
    'production Worker name': c => { c.name = 'owasp-oasis'; },
    'preview Worker name': c => { c.name = 'owasp-oasis-app-preview'; },
    'production D1 id': c => { c.d1_databases[0].database_id = PROD_D1; },
    'production D1 name': c => { c.d1_databases[0].database_name = 'oasis-db'; },
    'production KV id': c => { c.kv_namespaces[0].id = PROD_KV; },
    'KV preview id': c => { c.kv_namespaces[0].preview_id = 'b'.repeat(32); },
    'a second D1': c => { c.d1_databases.push({ ...c.d1_databases[0] }); },
    routes: c => { c.routes = [{ pattern: 'www.owasp-oasis.org/*', zone_name: 'owasp-oasis.org' }]; },
    'workers.dev off': c => { c.workers_dev = false; },
    'env sections': c => { c.env = { production: {} }; },
    'production ENVIRONMENT': c => { c.vars.ENVIRONMENT = 'production'; },
    'live email': c => { c.vars.WELCOME_EMAIL_MODE = 'live'; },
    'send_email binding': c => { c.send_email = [{ name: 'WELCOME_EMAIL' }]; },
    'cron triggers': c => { c.triggers = { crons: ['0 * * * *'] }; },
    'real GitHub API': c => { c.vars.GITHUB_API_BASE = 'https://api.github.com'; },
    'real HubSpot': c => { c.vars.HUBSPOT_API_BASE = 'https://api.hubapi.com'; },
    'production callback': c => { c.vars.OAUTH_CALLBACK_URL = 'https://www.owasp-oasis.org/api/auth/callback'; },
    'production workflow name': c => { c.workflows[0].name = 'oasis-canonical-sync'; },
    'workflow on another script': c => { c.workflows[0].script_name = 'owasp-oasis'; },
    'missing workflow': c => { c.workflows.pop(); },
    'zone id': c => { c.vars.CLOUDFLARE_ZONE_ID = production.vars.CLOUDFLARE_ZONE_ID; },
    'service binding': c => { c.services = [{ binding: 'X', service: 'owasp-oasis' }]; },
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    test(`rejects ${name}`, () => {
      const config = structuredClone(goodConfig());
      mutate(config);
      assert.throws(() => assertSafeAppConfig(config, protectedSet), SafetyError);
    });
  }

  test('only oasis-acc-* names may be touched', () => {
    for (const bad of ['owasp-oasis', 'owasp-oasis-app-preview', 'oasis-db', 'oasis-acc-', 'oasis-acc-UPPER', 'x-oasis-acc-a']) {
      assert.throws(() => assertAcceptanceName(bad), SafetyError, bad);
    }
    assert.equal(assertAcceptanceName('oasis-acc-pr1-tabcdef'), 'oasis-acc-pr1-tabcdef');
  });

  test('cloud credentials must be explicit', () => {
    assert.throws(() => assertCloudCredentials({}), SafetyError);
    assert.throws(() => assertCloudCredentials({ CLOUDFLARE_API_TOKEN: 't', CLOUDFLARE_ACCOUNT_ID: 'nope' }), SafetyError);
    assert.deepEqual(assertCloudCredentials({ CLOUDFLARE_API_TOKEN: 't', CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32) }), { token: 't', accountId: 'f'.repeat(32) });
  });

  test('wrangler is never run with --env or a non-acceptance config', () => {
    const credentials = { token: 't', accountId: 'f'.repeat(32) };
    const spawnImpl = () => { throw new Error('must not spawn'); };
    assert.throws(() => runWrangler(root, ['deploy', '--env', 'production', '--config', '.wrangler/acceptance/x/wrangler.json'], { credentials, spawnImpl }), SafetyError);
    assert.throws(() => runWrangler(root, ['deploy', '--env=production', '--config', '.wrangler/acceptance/x/wrangler.json'], { credentials, spawnImpl }), SafetyError);
    assert.throws(() => runWrangler(root, ['deploy'], { credentials, spawnImpl }), SafetyError);
    assert.throws(() => runWrangler(root, ['deploy', '--config', 'wrangler.toml'], { credentials, spawnImpl }), SafetyError);
  });
});

describe('database bootstrap', () => {
  test('schema.sql plus every migration applies, skipping only columns schema.sql already has', async () => {
    const { statements, skipped } = await schemaStatements(root);
    assert.ok(statements.length > 50);
    for (const s of skipped) assert.match(s.statement, /ADD COLUMN/i, JSON.stringify(s));
  });

  test('the bootstrap builds a complete database with the migration ledger and seed', async () => {
    const sql = await bootstrapSql(root, { now: '2026-12-01T00:00:00.000Z' });
    const db = new DatabaseSync(':memory:');
    db.exec(sql);
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name));
    for (const table of ['registrations', 'repos', 'pull_requests', 'sync_job_runs', 'teams', 'user_roles', 'email_outbox_capture', 'd1_migrations']) {
      assert.ok(tables.has(table), `missing ${table}`);
    }
    const ledger = db.prepare('SELECT name FROM d1_migrations ORDER BY id').all().map(r => r.name);
    assert.deepEqual(ledger, await migrationNames(root));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM repos').get().n, dataset.repos.length);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pull_requests').get().n, dataset.pulls.length);
    // Migration 0009 also seeds the project's bootstrap admin; only check the personas.
    const roles = db.prepare("SELECT github_login, role FROM user_roles WHERE github_login LIKE 'acc-%' ORDER BY github_user_id").all().map(r => `${r.github_login}:${r.role}`);
    assert.deepEqual(roles, dataset.personas.filter(p => p.role !== 'member').map(p => `${p.login}:${p.role}`));
    db.close();
  });

  test('seed SQL escapes quotes', () => {
    const data = structuredClone(dataset);
    data.repos[0].description = "it's quoted";
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE user_roles (github_user_id, github_login, role, assigned_by_github_user_id, created_at, updated_at); CREATE TABLE repos (id, name, full_name, description, language, open_prs, stars, upstream_url, active, synced_at); CREATE TABLE pull_requests (id, repo_id, repo_name, number, title, state, author, html_url, comment_count, head_sha, merged_at, created_at, updated_at, synced_at); CREATE TABLE sync_state (key PRIMARY KEY, value);');
    db.exec(seedSql(data, 'now'));
    assert.equal(db.prepare('SELECT description FROM repos WHERE id = ?').get(data.repos[0].id).description, "it's quoted");
    db.close();
  });
});

/** In-memory stand-in for the Cloudflare REST API surface the CLI uses. */
function fakeCloudflare(initial = []) {
  const resources = [...initial];
  const calls = [];
  const api = {
    calls, resources,
    async subdomain() { return 'acc-test'; },
    async listAcceptanceResources() { return resources.filter(r => r.name.startsWith('oasis-acc-')).map(r => ({ ...r })); },
    async createD1(name) { assertAcceptanceName(name); const id = `d1-${resources.length}`; resources.push({ kind: 'd1', name, id }); calls.push(['createD1', name]); return id; },
    async createKv(name) { assertAcceptanceName(name); const id = `kv-${resources.length}`; resources.push({ kind: 'kv', name, id }); calls.push(['createKv', name]); return id; },
    async deleteResource(resource, set) {
      // Use the real guard logic by delegating to CloudflareApi with a stubbed request.
      const { CloudflareApi } = await import('./cloud.mjs');
      const real = new CloudflareApi({ token: 't', accountId: 'f'.repeat(32), fetchImpl: async () => new Response('{"success":true}') });
      await real.deleteResource(resource, set);
      calls.push(['delete', resource.kind, resource.name]);
      const index = resources.findIndex(r => r.name === resource.name && r.kind === resource.kind);
      if (index >= 0) resources.splice(index, 1);
    },
  };
  return api;
}

describe('cloud tier (fake Cloudflare API, no network)', () => {
  const saved = {};
  before(() => {
    for (const key of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID']) saved[key] = process.env[key];
    process.env.CLOUDFLARE_API_TOKEN = 'test-token';
    process.env.CLOUDFLARE_ACCOUNT_ID = 'f'.repeat(32);
  });
  after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test('up creates only acceptance resources and deploys with generated configs', async () => {
    const id = makeEnvId('unit-up');
    const api = fakeCloudflare();
    const wranglerCalls = [];
    const wrangler = async (_root, args) => { wranglerCalls.push(args); return ''; };
    try {
      const { state } = await upCloud({ root, id, api, wrangler, health: async () => {} });
      assert.equal(state.status, 'ready');
      assert.equal(state.base_url, `https://oasis-acc-${id}.acc-test.workers.dev`);
      assert.deepEqual(api.calls.map(c => c[0]), ['createD1', 'createKv']);
      assert.deepEqual(wranglerCalls.map(a => a.slice(0, 2).join(' ')), ['deploy --config', 'd1 execute', 'deploy --config']);
      for (const args of wranglerCalls) {
        assert.ok(!args.includes('--env'));
        assert.match(args[args.indexOf('--config') + 1], /\.wrangler\/acceptance\//);
      }
      const appConfig = JSON.parse(await readFile(wranglerCalls[2][2], 'utf8'));
      assert.doesNotThrow(() => assertSafeAppConfig(appConfig, protectedSet));
      assert.equal(appConfig.d1_databases[0].database_id, state.d1_id);
      assert.equal(readState(root, id).tier, 'cloud');
    } finally {
      removeState(root, id);
    }
  });

  test('up refuses to reuse an id that already has resources', async () => {
    const id = makeEnvId('unit-dup');
    const api = fakeCloudflare([{ kind: 'd1', name: `oasis-acc-${id}`, id: 'x' }]);
    try {
      await assert.rejects(upCloud({ root, id, api, wrangler: async () => '', health: async () => {} }), /already has resources/);
      assert.equal(api.calls.length, 0);
    } finally {
      removeState(root, id);
    }
  });

  test('down deletes exactly one environment, Workers first', async () => {
    const id = makeEnvId('unit-down');
    const other = makeEnvId('other');
    const mine = resourceNames(id);
    const api = fakeCloudflare([
      { kind: 'kv', name: mine.kv, id: 'kv-mine' },
      { kind: 'd1', name: mine.d1, id: 'd1-mine' },
      ...WORKFLOWS.map(w => ({ kind: 'workflow', name: mine.workflows[w.binding], id: mine.workflows[w.binding] })),
      { kind: 'worker', name: mine.worker, id: mine.worker },
      { kind: 'worker', name: mine.githubWorker, id: mine.githubWorker },
      { kind: 'worker', name: resourceNames(other).worker, id: 'o' },
      { kind: 'worker', name: 'owasp-oasis', id: 'owasp-oasis' },
    ]);
    const deleted = await downCloud({ root, id, api });
    assert.equal(deleted.length, 8);
    assert.deepEqual([...new Set(api.calls.map(c => c[1]))], ['worker', 'workflow', 'd1', 'kv']);
    assert.deepEqual(api.resources.map(r => r.name).sort(), [resourceNames(other).worker, 'owasp-oasis'].sort());
  });

  test('janitor deletes stale acceptance resources only', async () => {
    const now = Date.UTC(2026, 11, 6, 12);
    const stale = resourceNames(makeEnvId('old', now - 7 * 3_600_000));
    const fresh = resourceNames(makeEnvId('new', now - 3_600_000));
    const api = fakeCloudflare([
      { kind: 'worker', name: stale.worker, id: stale.worker },
      { kind: 'd1', name: stale.d1, id: 'd1-stale' },
      { kind: 'worker', name: fresh.worker, id: fresh.worker },
      { kind: 'kv', name: fresh.kv, id: 'kv-fresh' },
      { kind: 'worker', name: 'owasp-oasis', id: 'owasp-oasis' },
    ]);
    const removed = await janitor({ root, now, api, maxAgeHours: 6 });
    assert.deepEqual(removed.map(r => r.name).sort(), [stale.d1, stale.worker].sort());
    assert.deepEqual(api.resources.map(r => r.name).sort(), [fresh.kv, fresh.worker, 'owasp-oasis'].sort());
  });

  test('janitor dry run deletes nothing', async () => {
    const api = fakeCloudflare([{ kind: 'worker', name: 'oasis-acc-handmade', id: 'x' }]);
    const removed = await janitor({ root, api, dryRun: true });
    assert.equal(removed.length, 1);
    assert.equal(api.resources.length, 1);
  });

  test('deleting refuses production ids even under an acceptance name', async () => {
    const real = await readProtected(root);
    const { CloudflareApi } = await import('./cloud.mjs');
    const api = new CloudflareApi({ token: 't', accountId: 'f'.repeat(32), fetchImpl: async () => { throw new Error('must not call the API'); } });
    await assert.rejects(api.deleteResource({ kind: 'd1', name: 'oasis-acc-x-tabcdef', id: PROD_D1 }, real), SafetyError);
    await assert.rejects(api.deleteResource({ kind: 'kv', name: 'oasis-acc-x-tabcdef', id: PROD_KV }, real), SafetyError);
    await assert.rejects(api.deleteResource({ kind: 'worker', name: 'owasp-oasis', id: 'owasp-oasis' }, real), SafetyError);
    await assert.rejects(api.deleteResource({ kind: 'd1', name: 'oasis-db', id: 'x' }, real), SafetyError);
  });

  test('deletion order and env membership helpers', () => {
    const id = 'a-tabcdef';
    const names = resourceNames(id);
    assert.ok(belongsToEnv({ name: names.githubWorker }, id));
    assert.ok(!belongsToEnv({ name: `${names.worker}x` }, id));
    assert.deepEqual(sortForDeletion([{ kind: 'kv' }, { kind: 'worker' }, { kind: 'd1' }, { kind: 'workflow' }]).map(r => r.kind), ['worker', 'workflow', 'd1', 'kv']);
  });
});
