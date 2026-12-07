// Cloud tier: real, short-lived Cloudflare resources named oasis-acc-<id>*.
// Resource creation, listing and deletion use the Cloudflare REST API (structured
// JSON, creation times for the janitor); deploys and the D1 bootstrap use Wrangler
// with a generated config that only names acceptance resources. Every call that
// creates, changes or deletes something passes a safety check first.
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import {
  appSecrets, appWranglerConfig, createdAtFromName, fakeGitHubSecrets, fakeGitHubWranglerConfig,
  generateSecrets, PREFIX, resourceNames,
} from './config.mjs';
import { bootstrapSql } from './database.mjs';
import {
  assertAcceptanceName, assertCloudCredentials, assertSafeAppConfig, assertSafeFakeGitHubConfig,
  protectedResources, SafetyError,
} from './safety.mjs';
import { readState, removeState, writeEnvFile, writeState } from './state.mjs';

const API = 'https://api.cloudflare.com/client/v4';

export class CloudflareApi {
  constructor({ token, accountId, fetchImpl = fetch }) {
    this.token = token;
    this.accountId = accountId;
    this.fetch = fetchImpl;
  }

  async request(method, path, body) {
    const response = await this.fetch(`${API}/accounts/${this.accountId}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.success === false) {
      const errors = (payload.errors ?? []).map(e => `${e.code}: ${e.message}`).join('; ');
      const error = new Error(`Cloudflare API ${method} ${path} failed (${response.status}) ${errors}`);
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  async listAll(path) {
    const out = [];
    for (let page = 1; page <= 50; page += 1) {
      const sep = path.includes('?') ? '&' : '?';
      const payload = await this.request('GET', `${path}${sep}page=${page}&per_page=100`);
      const items = payload.result ?? [];
      out.push(...items);
      const info = payload.result_info;
      if (!items.length || !info || (info.total_pages ? page >= info.total_pages : items.length < 100)) break;
    }
    return out;
  }

  async subdomain() {
    return (await this.request('GET', '/workers/subdomain')).result.subdomain;
  }

  // ── Listing (filtered to acceptance names) ──
  async listD1() {
    return (await this.listAll(`/d1/database?name=${encodeURIComponent(PREFIX)}`))
      .filter(db => db.name?.startsWith(PREFIX))
      .map(db => ({ kind: 'd1', name: db.name, id: db.uuid, created_at: db.created_at }));
  }

  async listKv() {
    return (await this.listAll('/storage/kv/namespaces'))
      .filter(ns => ns.title?.startsWith(PREFIX))
      .map(ns => ({ kind: 'kv', name: ns.title, id: ns.id, created_at: null }));
  }

  async listWorkers() {
    return ((await this.request('GET', '/workers/scripts')).result ?? [])
      .filter(s => s.id?.startsWith(PREFIX))
      .map(s => ({ kind: 'worker', name: s.id, id: s.id, created_at: s.created_on }));
  }

  async listWorkflows() {
    return (await this.listAll('/workflows'))
      .filter(w => w.name?.startsWith(PREFIX))
      .map(w => ({ kind: 'workflow', name: w.name, id: w.name, created_at: w.created_on }));
  }

  async listAcceptanceResources() {
    const [workers, workflows, d1, kv] = await Promise.all([this.listWorkers(), this.listWorkflows(), this.listD1(), this.listKv()]);
    return [...workers, ...workflows, ...d1, ...kv];
  }

  // ── Creating ──
  async createD1(name) {
    assertAcceptanceName(name, 'D1 database');
    const { result } = await this.request('POST', '/d1/database', { name });
    return result.uuid;
  }

  async createKv(title) {
    assertAcceptanceName(title, 'KV namespace');
    const { result } = await this.request('POST', '/storage/kv/namespaces', { title });
    return result.id;
  }

  // ── Deleting (each checks the name, and the id against production) ──
  async deleteResource(resource, protectedSet) {
    assertAcceptanceName(resource.name, resource.kind);
    const ignoreMissing = async promise => {
      try { await promise; } catch (error) { if (error.status !== 404) throw error; }
    };
    switch (resource.kind) {
      case 'worker':
        if (protectedSet.workers.has(resource.name)) throw new SafetyError(`refusing to delete Worker ${resource.name}`);
        return ignoreMissing(this.request('DELETE', `/workers/scripts/${encodeURIComponent(resource.name)}?force=true`));
      case 'workflow':
        if (protectedSet.workflows.has(resource.name)) throw new SafetyError(`refusing to delete Workflow ${resource.name}`);
        return ignoreMissing(this.request('DELETE', `/workflows/${encodeURIComponent(resource.name)}`));
      case 'd1':
        if (protectedSet.d1Ids.has(resource.id) || protectedSet.d1Names.has(resource.name)) throw new SafetyError(`refusing to delete D1 ${resource.name}`);
        return ignoreMissing(this.request('DELETE', `/d1/database/${encodeURIComponent(resource.id)}`));
      case 'kv':
        if (protectedSet.kvIds.has(resource.id)) throw new SafetyError(`refusing to delete KV ${resource.name}`);
        return ignoreMissing(this.request('DELETE', `/storage/kv/namespaces/${encodeURIComponent(resource.id)}`));
      default:
        throw new Error(`unknown resource kind ${resource.kind}`);
    }
  }
}

/** Workers first (they hold the bindings), then Workflows, then storage. */
const DELETE_ORDER = { worker: 0, workflow: 1, d1: 2, kv: 3 };
export const sortForDeletion = resources => [...resources].sort((a, b) => DELETE_ORDER[a.kind] - DELETE_ORDER[b.kind]);

/** Every resource belonging to one environment id, as a list of names. */
export function belongsToEnv(resource, id) {
  const names = resourceNames(id);
  const all = new Set([names.worker, names.githubWorker, names.d1, names.kv, ...Object.values(names.workflows)]);
  return all.has(resource.name);
}

export async function readProtected(root) {
  const { unstable_readConfig } = await import('wrangler');
  const config = resolve(root, 'wrangler.toml');
  return protectedResources([unstable_readConfig({ config }), unstable_readConfig({ config, env: 'production' })]);
}

/** Run Wrangler with the acceptance token. Never with --env: generated configs have none. */
export function runWrangler(root, args, { credentials, log = () => {}, spawnImpl = spawn } = {}) {
  if (args.some(a => a === '--env' || a === '-e' || a.startsWith('--env='))) throw new SafetyError('Wrangler must not be run with --env');
  const configIndex = args.indexOf('--config');
  if (configIndex === -1 || !args[configIndex + 1]?.includes('.wrangler/acceptance/')) {
    throw new SafetyError('Wrangler must be run with a generated acceptance config');
  }
  return new Promise((resolveRun, reject) => {
    log(`wrangler ${args.join(' ')}`);
    const child = spawnImpl(resolve(root, 'node_modules/.bin/wrangler'), args, {
      cwd: root,
      env: { ...process.env, CLOUDFLARE_API_TOKEN: credentials.token, CLOUDFLARE_ACCOUNT_ID: credentials.accountId, WRANGLER_SEND_METRICS: 'false', CI: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('error', reject);
    child.on('close', code => (code === 0 ? resolveRun(output) : reject(new Error(`wrangler ${args[0]} exited with ${code}\n${output.slice(-4000)}`))));
  });
}

async function waitForHealth(url, token, { timeoutMs = 180_000, log = () => {} } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { headers: token ? { 'x-acceptance-control-token': token } : {} });
      if (response.ok) return;
      last = `${response.status}`;
    } catch (error) {
      last = error.message;
    }
    await new Promise(done => setTimeout(done, 3000));
  }
  log(`health check timed out (${last})`);
  throw new Error(`${url} did not become healthy within ${timeoutMs / 1000}s (last: ${last})`);
}

export async function upCloud({ root, id, seed = true, log = () => {}, api: injectedApi, wrangler = runWrangler, health = waitForHealth, healthTimeoutMs }) {
  const credentials = assertCloudCredentials();
  const api = injectedApi ?? new CloudflareApi(credentials);
  const protectedSet = await readProtected(root);
  const names = resourceNames(id);
  for (const name of [names.worker, names.githubWorker, names.d1, names.kv, ...Object.values(names.workflows)]) assertAcceptanceName(name);

  const existing = (await api.listAcceptanceResources()).filter(r => belongsToEnv(r, id));
  if (existing.length) throw new Error(`environment ${id} already has resources (${existing.map(r => r.name).join(', ')}); run acc:down first`);

  const subdomain = await api.subdomain();
  const baseUrl = `https://${names.worker}.${subdomain}.workers.dev`;
  const githubUrl = `https://${names.githubWorker}.${subdomain}.workers.dev`;
  const secrets = generateSecrets();
  const state = {
    id, tier: 'cloud', status: 'creating', created_at: new Date().toISOString(),
    base_url: baseUrl, github_url: githubUrl,
    control_token: secrets.ACCEPTANCE_CONTROL_TOKEN,
    github_control_token: secrets.FAKE_GITHUB_CONTROL_TOKEN,
    admin_secret: secrets.ADMIN_SECRET,
    resources: names,
  };
  writeState(root, id, state);

  log(`creating D1 ${names.d1} and KV ${names.kv}`);
  state.d1_id = await api.createD1(names.d1);
  writeState(root, id, state);
  state.kv_id = await api.createKv(names.kv);
  writeState(root, id, state);

  const { unstable_readConfig } = await import('wrangler');
  const production = unstable_readConfig({ config: resolve(root, 'wrangler.toml'), env: 'production' });
  const appConfig = assertSafeAppConfig(appWranglerConfig({ id, production, root, d1Id: state.d1_id, kvId: state.kv_id, baseUrl, githubUrl }), protectedSet);
  const githubConfig = assertSafeFakeGitHubConfig(fakeGitHubWranglerConfig({ id, root }), protectedSet);
  const appConfigPath = writeEnvFile(root, id, 'wrangler.json', `${JSON.stringify(appConfig, null, 2)}\n`);
  const githubConfigPath = writeEnvFile(root, id, 'github.wrangler.json', `${JSON.stringify(githubConfig, null, 2)}\n`);
  const appSecretsPath = writeEnvFile(root, id, 'app.secrets.json', JSON.stringify(appSecrets(secrets)));
  const githubSecretsPath = writeEnvFile(root, id, 'github.secrets.json', JSON.stringify(fakeGitHubSecrets(secrets)));
  const bootstrapPath = writeEnvFile(root, id, 'bootstrap.sql', await bootstrapSql(root, { seed }));

  log(`deploying fake GitHub ${names.githubWorker}`);
  await wrangler(root, ['deploy', '--config', githubConfigPath, '--secrets-file', githubSecretsPath], { credentials, log });
  await health(`${githubUrl}/__health`, null, { timeoutMs: healthTimeoutMs, log });

  log(`bootstrapping D1 ${names.d1}`);
  await wrangler(root, ['d1', 'execute', names.d1, '--remote', '--yes', '--file', bootstrapPath, '--config', appConfigPath], { credentials, log });

  log(`deploying app ${names.worker}`);
  await wrangler(root, ['deploy', '--config', appConfigPath, '--secrets-file', appSecretsPath], { credentials, log });
  await health(`${baseUrl}/api/__acceptance/health`, secrets.ACCEPTANCE_CONTROL_TOKEN, { timeoutMs: healthTimeoutMs, log });

  state.status = 'ready';
  const statePath = writeState(root, id, state);
  return { state, statePath };
}

/** Delete every resource of one environment, found by name (not only by recorded ids). */
export async function downCloud({ root, id, log = () => {}, api: injectedApi, dryRun = false }) {
  const credentials = assertCloudCredentials();
  const api = injectedApi ?? new CloudflareApi(credentials);
  const protectedSet = await readProtected(root);
  const resources = sortForDeletion((await api.listAcceptanceResources()).filter(r => belongsToEnv(r, id)));
  for (const resource of resources) {
    log(`${dryRun ? 'would delete' : 'deleting'} ${resource.kind} ${resource.name}`);
    if (!dryRun) await api.deleteResource(resource, protectedSet);
  }
  if (!dryRun && readState(root, id)) removeState(root, id);
  return resources;
}

/** Delete acceptance resources older than maxAgeHours, whichever run created them. */
export async function janitor({ root, maxAgeHours = 6, now = Date.now(), log = () => {}, api: injectedApi, dryRun = false }) {
  const credentials = assertCloudCredentials();
  const api = injectedApi ?? new CloudflareApi(credentials);
  const protectedSet = await readProtected(root);
  const cutoff = now - maxAgeHours * 3_600_000;
  const stale = [];
  for (const resource of await api.listAcceptanceResources()) {
    const fromName = createdAtFromName(resource.name);
    const fromApi = resource.created_at ? Date.parse(resource.created_at) : NaN;
    const createdAt = fromName ?? (Number.isFinite(fromApi) ? fromApi : null);
    // Unknown age: treat as stale. Every name we create carries its time.
    if (createdAt === null || createdAt < cutoff) stale.push(resource);
  }
  for (const resource of sortForDeletion(stale)) {
    log(`${dryRun ? 'would delete' : 'deleting'} ${resource.kind} ${resource.name}`);
    if (!dryRun) await api.deleteResource(resource, protectedSet);
  }
  return stale;
}
