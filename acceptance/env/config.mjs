// Names, secrets and generated Wrangler configurations for one acceptance
// environment. Pure functions: nothing here touches the network or disk, so the
// safety rails in safety.mjs can check every value before anything is created.
import { randomBytes } from 'node:crypto';

export const PREFIX = 'oasis-acc-';
// Local workerd may lag the production compatibility date; Miniflare uses this.
export const LOCAL_COMPATIBILITY_DATE = '2026-06-10';
export const WORKFLOWS = [
  { suffix: 'canonical-sync', binding: 'CANONICAL_SYNC_WORKFLOW', class_name: 'CanonicalSyncWorkflow' },
  { suffix: 'orphan-cleanup', binding: 'ORPHAN_CLEANUP_WORKFLOW', class_name: 'OrphanCleanupWorkflow' },
  { suffix: 'hubspot-sync', binding: 'HUBSPOT_SYNC_WORKFLOW', class_name: 'HubSpotSyncWorkflow' },
  { suffix: 'manual-sync-jobs', binding: 'MANUAL_SYNC_JOB_WORKFLOW', class_name: 'ManualSyncJobWorkflow' },
];

const RESOURCE_SUFFIXES = ['github', ...WORKFLOWS.map(w => w.suffix)];
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_ID_LENGTH = 32; // keeps oasis-acc-<id>-manual-sync-jobs under 64 characters

/**
 * Build an environment id: a readable label plus the creation time in base-36
 * seconds. The janitor reads the age back from the suffix, so every resource
 * name carries its own creation time.
 */
export function makeEnvId(label = 'local', now = Date.now()) {
  const slug = String(label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'env';
  return assertEnvId(`${slug}-${Math.floor(now / 1000).toString(36)}`);
}

export function assertEnvId(id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id) || id.length > MAX_ID_LENGTH) {
    throw new Error(`Invalid acceptance environment id ${JSON.stringify(id)}: use lowercase letters, digits and single hyphens, at most ${MAX_ID_LENGTH} characters.`);
  }
  return id;
}

/** Creation time (ms) encoded in an environment id or resource name, or null. */
export function createdAtFromName(name) {
  if (typeof name !== 'string' || !name.startsWith(PREFIX)) return null;
  let id = name.slice(PREFIX.length);
  // Strip the resource suffix, leaving <label>-<time>.
  for (const suffix of RESOURCE_SUFFIXES) {
    if (id.endsWith(`-${suffix}`)) { id = id.slice(0, -suffix.length - 1); break; }
  }
  const time = id.split('-').at(-1);
  if (!/^[0-9a-z]{6,7}$/.test(time) || id === time) return null;
  const seconds = parseInt(time, 36);
  // Plausible window: 2024-01-01 .. 2100-01-01.
  return seconds > 1704067200 && seconds < 4102444800 ? seconds * 1000 : null;
}

export function resourceNames(id) {
  assertEnvId(id);
  const base = `${PREFIX}${id}`;
  return {
    id,
    worker: base,
    githubWorker: `${base}-github`,
    d1: base,
    kv: base,
    workflows: Object.fromEntries(WORKFLOWS.map(w => [w.binding, `${base}-${w.suffix}`])),
  };
}

const token = (bytes = 32) => randomBytes(bytes).toString('hex');

/** Fresh per-run secrets. Never derived from, or copied out of, production. */
export function generateSecrets() {
  return {
    ADMIN_SECRET: token(),
    TOKEN_ENCRYPTION_KEY: token(),
    ACCEPTANCE_CONTROL_TOKEN: token(),
    GITHUB_TOKEN: `fake-server-${token(16)}`,
    GITHUB_CLIENT_ID: `fake-client-${token(8)}`,
    GITHUB_CLIENT_SECRET: token(),
    HUBSPOT_TOKEN: `fake-hubspot-${token(16)}`,
    FAKE_GITHUB_CONTROL_TOKEN: token(),
  };
}

/** Non-secret app vars. URLs are absolute origins without a trailing slash. */
export function appVars({ baseUrl, githubUrl }) {
  return {
    ENVIRONMENT: 'acceptance',
    OAUTH_CALLBACK_URL: `${baseUrl}/api/auth/callback`,
    GITHUB_API_BASE: githubUrl,
    GITHUB_WEB_BASE: githubUrl,
    HUBSPOT_API_BASE: `${githubUrl}/hubspot`,
    WELCOME_EMAIL_MODE: 'capture',
    WELCOME_EMAIL_FROM: 'OASIS Acceptance <welcome@acceptance.invalid>',
    RATE_LIMIT_MAX: '1000',
  };
}

/** Secrets the app Worker needs. */
export function appSecrets(secrets) {
  const keys = ['ADMIN_SECRET', 'TOKEN_ENCRYPTION_KEY', 'ACCEPTANCE_CONTROL_TOKEN', 'GITHUB_TOKEN', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'HUBSPOT_TOKEN'];
  return Object.fromEntries(keys.map(k => [k, secrets[k]]));
}

/** Secrets the fake GitHub Worker needs; they mirror the app's view of GitHub. */
export function fakeGitHubSecrets(secrets) {
  return {
    FAKE_GITHUB_CONTROL_TOKEN: secrets.FAKE_GITHUB_CONTROL_TOKEN,
    FAKE_GITHUB_SERVER_TOKEN: secrets.GITHUB_TOKEN,
    FAKE_GITHUB_CLIENT_ID: secrets.GITHUB_CLIENT_ID,
    FAKE_GITHUB_CLIENT_SECRET: secrets.GITHUB_CLIENT_SECRET,
    FAKE_HUBSPOT_TOKEN: secrets.HUBSPOT_TOKEN,
  };
}

/**
 * Wrangler config for the app Worker. `production` is the parsed production
 * config (unstable_readConfig), used only for compatibility settings and assets
 * options; bindings never come from it.
 */
export function appWranglerConfig({ id, production, root, d1Id, kvId, baseUrl, githubUrl, compatibilityDate }) {
  const names = resourceNames(id);
  return {
    name: names.worker,
    main: `${root}/dist-worker/index.js`,
    compatibility_date: compatibilityDate ?? production.compatibility_date,
    compatibility_flags: production.compatibility_flags ?? [],
    workers_dev: true,
    preview_urls: false,
    routes: [],
    assets: {
      directory: `${root}/dist`,
      binding: production.assets?.binding ?? 'ASSETS',
      not_found_handling: production.assets?.not_found_handling ?? 'single-page-application',
      run_worker_first: production.assets?.run_worker_first ?? true,
    },
    d1_databases: [{ binding: 'DB', database_name: names.d1, database_id: d1Id, migrations_dir: `${root}/migrations` }],
    kv_namespaces: [{ binding: 'RATE_KV', id: kvId }],
    workflows: WORKFLOWS.map(w => ({ name: names.workflows[w.binding], binding: w.binding, class_name: w.class_name })),
    triggers: { crons: [] },
    vars: appVars({ baseUrl, githubUrl }),
    observability: { enabled: true, head_sampling_rate: 1 },
  };
}

/** Wrangler config for the fake GitHub Worker (cloud tier). */
export function fakeGitHubWranglerConfig({ id, root }) {
  const names = resourceNames(id);
  return {
    name: names.githubWorker,
    main: `${root}/acceptance/fake-github/worker.mjs`,
    compatibility_date: LOCAL_COMPATIBILITY_DATE,
    workers_dev: true,
    preview_urls: false,
    routes: [],
    durable_objects: { bindings: [{ name: 'FAKE_GITHUB_STATE', class_name: 'FakeGitHubState' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['FakeGitHubState'] }],
    triggers: { crons: [] },
  };
}
