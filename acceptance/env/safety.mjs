// Safety rails for the cloud tier. Every check runs before any remote call and
// throws on the first problem, so a mistake can never reach the production
// Workers, D1 database or KV namespace that www and preview share.
import { PREFIX, WORKFLOWS } from './config.mjs';

export const PROTECTED_WORKERS = new Set(['owasp-oasis', 'owasp-oasis-app-preview']);
export const PROTECTED_D1_NAMES = new Set(['oasis-db']);

export class SafetyError extends Error {
  constructor(message) {
    super(`Acceptance safety check failed: ${message}`);
    this.name = 'SafetyError';
  }
}

const fail = message => { throw new SafetyError(message); };

/** A resource name we are allowed to create, change or delete. */
export function assertAcceptanceName(name, kind = 'resource') {
  if (typeof name !== 'string' || !name.startsWith(PREFIX) || name.length <= PREFIX.length) {
    fail(`${kind} name ${JSON.stringify(name)} does not start with ${PREFIX}`);
  }
  if (PROTECTED_WORKERS.has(name) || PROTECTED_D1_NAMES.has(name)) fail(`${kind} name ${name} is a production resource`);
  if (!/^[a-z0-9-]+$/.test(name) || name.length > 63) fail(`${kind} name ${name} is not a valid acceptance name`);
  return name;
}

/**
 * Collect every Worker name, D1 id/name, KV id and workflow name used by the
 * real deployments, from the parsed default (preview) and production configs.
 */
export function protectedResources(configs) {
  const out = { workers: new Set(PROTECTED_WORKERS), d1Ids: new Set(), d1Names: new Set(PROTECTED_D1_NAMES), kvIds: new Set(), workflows: new Set() };
  for (const config of configs) {
    if (config.name) out.workers.add(config.name);
    for (const db of config.d1_databases ?? []) {
      if (db.database_id) out.d1Ids.add(db.database_id);
      if (db.preview_database_id) out.d1Ids.add(db.preview_database_id);
      if (db.database_name) out.d1Names.add(db.database_name);
    }
    for (const kv of config.kv_namespaces ?? []) {
      if (kv.id) out.kvIds.add(kv.id);
      if (kv.preview_id) out.kvIds.add(kv.preview_id);
    }
    for (const wf of config.workflows ?? []) if (wf.name) out.workflows.add(wf.name);
  }
  return out;
}

/** Check a generated app Worker config. */
export function assertSafeAppConfig(config, protectedSet) {
  assertAcceptanceName(config.name, 'Worker');
  if (protectedSet.workers.has(config.name)) fail(`Worker ${config.name} is a production Worker`);
  if (config.env) fail('generated config must not contain [env.*] sections');
  if ((config.routes ?? []).length || config.route) fail('generated config must not have routes or custom domains');
  if (config.workers_dev !== true) fail('generated config must deploy to workers.dev only');
  if (config.vars?.ENVIRONMENT !== 'acceptance') fail('vars.ENVIRONMENT must be "acceptance"');
  if (config.vars?.WELCOME_EMAIL_MODE !== 'capture') fail('vars.WELCOME_EMAIL_MODE must be "capture"');
  if ((config.send_email ?? []).length) fail('generated config must not bind send_email');
  if ((config.triggers?.crons ?? []).length) fail('generated config must not have cron triggers');
  if (config.vars?.CLOUDFLARE_ZONE_ID) fail('generated config must not carry the production zone id');
  for (const key of ['GITHUB_API_BASE', 'GITHUB_WEB_BASE', 'HUBSPOT_API_BASE', 'OAUTH_CALLBACK_URL']) {
    const value = config.vars?.[key];
    if (typeof value !== 'string') fail(`vars.${key} is missing`);
    const host = new URL(value).hostname;
    if (/(^|\.)github\.com$|(^|\.)hubapi\.com$|(^|\.)owasp-oasis\.(org|com)$/.test(host)) fail(`vars.${key} points at a real host (${host})`);
  }
  const dbs = config.d1_databases ?? [];
  if (dbs.length !== 1) fail('generated config must bind exactly one D1 database');
  for (const db of dbs) {
    assertAcceptanceName(db.database_name, 'D1 database');
    if (protectedSet.d1Names.has(db.database_name)) fail(`D1 ${db.database_name} is a production database`);
    if (!db.database_id || protectedSet.d1Ids.has(db.database_id)) fail(`D1 id ${db.database_id} is missing or belongs to production`);
  }
  const kvs = config.kv_namespaces ?? [];
  if (kvs.length !== 1) fail('generated config must bind exactly one KV namespace');
  for (const kv of kvs) {
    if (!kv.id || protectedSet.kvIds.has(kv.id)) fail(`KV id ${kv.id} is missing or belongs to production`);
    if (kv.preview_id) fail('generated config must not set a KV preview_id');
  }
  const workflows = config.workflows ?? [];
  if (workflows.length !== WORKFLOWS.length) fail(`generated config must bind all ${WORKFLOWS.length} workflows`);
  for (const wf of workflows) {
    assertAcceptanceName(wf.name, 'Workflow');
    if (protectedSet.workflows.has(wf.name)) fail(`Workflow ${wf.name} is a production workflow`);
    if (wf.script_name) fail('generated workflows must not point at another script');
  }
  for (const binding of ['services', 'durable_objects', 'r2_buckets', 'queues', 'analytics_engine_datasets', 'hyperdrive']) {
    const value = config[binding];
    const entries = Array.isArray(value) ? value : value?.bindings;
    if (entries?.length) fail(`generated app config must not bind ${binding}`);
  }
  return config;
}

/** Check the generated fake GitHub Worker config. */
export function assertSafeFakeGitHubConfig(config, protectedSet) {
  assertAcceptanceName(config.name, 'Worker');
  if (!config.name.endsWith('-github')) fail('fake GitHub Worker name must end with -github');
  if (protectedSet.workers.has(config.name)) fail(`Worker ${config.name} is a production Worker`);
  if ((config.routes ?? []).length || config.route) fail('fake GitHub config must not have routes');
  if (config.workers_dev !== true) fail('fake GitHub config must deploy to workers.dev only');
  for (const key of ['d1_databases', 'kv_namespaces', 'workflows', 'send_email', 'services']) {
    if ((config[key] ?? []).length) fail(`fake GitHub config must not bind ${key}`);
  }
  return config;
}

/** The Cloudflare account and token must be explicit; never fall back to a logged-in session. */
export function assertCloudCredentials(env = process.env) {
  if (!env.CLOUDFLARE_API_TOKEN) fail('CLOUDFLARE_API_TOKEN is not set (use the dedicated acceptance token)');
  if (!/^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID ?? '')) fail('CLOUDFLARE_ACCOUNT_ID is not set to a 32-character account id');
  return { token: env.CLOUDFLARE_API_TOKEN, accountId: env.CLOUDFLARE_ACCOUNT_ID };
}
