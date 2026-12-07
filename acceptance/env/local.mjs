// Local tier: the built OASIS Worker (dist-worker + dist assets) in Miniflare,
// with an in-memory D1 and KV, all four Workflows bound, and the fake GitHub
// service on localhost. Every outbound request that is not for the fake GitHub
// origin is refused and logged to outbound-blocked.jsonl.
import { appendFileSync, existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { appSecrets, appWranglerConfig, generateSecrets, LOCAL_COMPATIBILITY_DATE, resourceNames } from './config.mjs';
import { applyToD1, bootstrapSql } from './database.mjs';
import { envDir, writeEnvFile, writeState } from './state.mjs';

// Placeholder ids: Miniflare keys local storage by them; nothing remote is used.
const LOCAL_D1_ID = '00000000-0000-4000-8000-00000000acc1';
const LOCAL_KV_ID = '0000000000000000000000000000acc1';

export async function freePort(host = '127.0.0.1') {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, host, () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

/** Rebuild a workerd Request for Node's fetch (passing it through directly fails). */
async function forward(request) {
  const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer();
  const response = await fetch(request.url, { method: request.method, headers: request.headers, body, redirect: 'manual' });
  const noBody = [101, 204, 205, 304].includes(response.status) || request.method === 'HEAD';
  return new Response(noBody ? null : await response.arrayBuffer(), { status: response.status, statusText: response.statusText, headers: response.headers });
}

async function workerModules(distWorker) {
  const files = (await readdir(distWorker, { recursive: true })).filter(n => n.endsWith('.js') && n !== 'index.js');
  return [{ type: 'ESModule', path: resolve(distWorker, 'index.js') }, ...files.map(n => ({ type: 'ESModule', path: resolve(distWorker, n) }))];
}

export async function startLocal({ root, id, port, githubPort = 0, host = '127.0.0.1', seed = true, log = () => {} }) {
  for (const required of ['dist-worker/index.js', 'dist/index.html']) {
    if (!existsSync(resolve(root, required))) throw new Error(`${required} is missing: run npm run build first (or drop --no-build).`);
  }
  const { Miniflare, convertV4MiniflareOptions } = await import('miniflare');
  const { unstable_readConfig, unstable_getMiniflareWorkerOptions } = await import('wrangler');
  const { startFakeGitHub } = await import('../fake-github/node-server.mjs');

  const names = resourceNames(id);
  const secrets = generateSecrets();
  const fake = await startFakeGitHub({
    port: githubPort, host,
    controlToken: secrets.FAKE_GITHUB_CONTROL_TOKEN,
    serverToken: secrets.GITHUB_TOKEN,
    clientId: secrets.GITHUB_CLIENT_ID,
    clientSecret: secrets.GITHUB_CLIENT_SECRET,
    hubspotToken: secrets.HUBSPOT_TOKEN,
  });
  const githubUrl = fake.origin;
  const appPort = port || await freePort(host);
  const baseUrl = `http://${host}:${appPort}`;

  const production = unstable_readConfig({ config: resolve(root, 'wrangler.toml'), env: 'production' });
  const config = appWranglerConfig({ id, production, root, d1Id: LOCAL_D1_ID, kvId: LOCAL_KV_ID, baseUrl, githubUrl, compatibilityDate: LOCAL_COMPATIBILITY_DATE });
  const configPath = writeEnvFile(root, id, 'wrangler.json', `${JSON.stringify(config, null, 2)}\n`);
  const { workerOptions } = unstable_getMiniflareWorkerOptions(configPath);

  const blockedLog = resolve(envDir(root, id), 'outbound-blocked.jsonl');
  const workerLog = resolve(envDir(root, id), 'worker.log');
  const distWorker = resolve(root, 'dist-worker');
  const mf = new Miniflare(convertV4MiniflareOptions({
    host, port: appPort,
    // Worker console output goes to worker.log (kept as a CI artifact), not the terminal.
    handleStructuredLogs: ({ timestamp, level, message }) => {
      appendFileSync(workerLog, `${new Date(timestamp).toISOString()} ${level} ${message}\n`);
    },
    name: names.worker,
    modules: await workerModules(distWorker),
    modulesRoot: distWorker,
    compatibilityDate: workerOptions.compatibilityDate,
    compatibilityFlags: workerOptions.compatibilityFlags,
    d1Databases: workerOptions.d1Databases,
    kvNamespaces: workerOptions.kvNamespaces,
    workflows: workerOptions.workflows,
    assets: workerOptions.assets,
    bindings: { ...workerOptions.bindings, ...appSecrets(secrets) },
    outboundService: async request => {
      if (new URL(request.url).origin === githubUrl) return forward(request);
      const entry = { at: new Date().toISOString(), method: request.method, url: request.url };
      appendFileSync(blockedLog, `${JSON.stringify(entry)}\n`);
      log(`blocked outbound request ${request.method} ${request.url}`);
      return new Response('Outbound requests are disabled in the acceptance environment.', { status: 503 });
    },
  }));
  await mf.ready;

  const db = await mf.getD1Database('DB');
  const statements = await applyToD1(db, await bootstrapSql(root, { seed }));
  log(`database bootstrapped (${statements} statements)`);

  const health = await fetch(`${baseUrl}/api/__acceptance/health`, { headers: { 'x-acceptance-control-token': secrets.ACCEPTANCE_CONTROL_TOKEN } });
  if (!health.ok) throw new Error(`acceptance health check failed: ${health.status} ${await health.text()}`);

  const state = {
    id, tier: 'local', status: 'ready', pid: process.pid,
    created_at: new Date().toISOString(),
    base_url: baseUrl, github_url: githubUrl,
    control_token: secrets.ACCEPTANCE_CONTROL_TOKEN,
    github_control_token: secrets.FAKE_GITHUB_CONTROL_TOKEN,
    admin_secret: secrets.ADMIN_SECRET,
    outbound_blocked_log: blockedLog,
    worker_log: workerLog,
    resources: names,
  };
  const statePath = writeState(root, id, state);

  return {
    state, statePath, mf, db,
    async stop() {
      await mf.dispose().catch(() => {});
      await new Promise(done => fake.server.close(() => done()));
    },
  };
}

/** Read-only helper for tests: blocked outbound requests recorded so far. */
export async function blockedRequests(state) {
  if (!state.outbound_blocked_log || !existsSync(state.outbound_blocked_log)) return [];
  return (await readFile(state.outbound_blocked_log, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
}
