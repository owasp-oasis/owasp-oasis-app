/**
 * What each environment is allowed to do.
 *
 * Before this module, behaviour was gated with ad-hoc `ENVIRONMENT === 'production'`
 * checks. Those checks still hold for production and preview: the values below
 * reproduce them exactly. The isolated `acceptance` environment additionally runs
 * the background jobs (sync, cleanup, HubSpot queue) because its outbound calls
 * go to stand-in services (see externalUrls.ts), never to real GitHub or HubSpot.
 */
import type { Env } from './types.js';

type CapabilityEnv = Pick<Partial<Env>, 'ENVIRONMENT' | 'RATE_LIMIT_MAX'>;

export const ACCEPTANCE = 'acceptance';

const DEFAULT_RATE_LIMIT_MAX = 5;
const MAX_RATE_LIMIT_OVERRIDE = 10_000;

export function isProduction(env: CapabilityEnv): boolean {
  return env.ENVIRONMENT === 'production';
}

export function isAcceptance(env: CapabilityEnv): boolean {
  return env.ENVIRONMENT === ACCEPTANCE;
}

/** Canonical sync, cleanup, manual job retries and scheduling controls. */
export function canRunSyncJobs(env: CapabilityEnv): boolean {
  return isProduction(env) || isAcceptance(env);
}

/** Draining hubspot_sync_queue into the CRM. */
export function canRunHubSpotSync(env: CapabilityEnv): boolean {
  return isProduction(env) || isAcceptance(env);
}

/** Pulling Cloudflare zone analytics. Real Cloudflare API only, so production only. */
export function canCollectCloudflareAnalytics(env: CapabilityEnv): boolean {
  return isProduction(env);
}

/** Recording first-party pageview analytics. Preview shares the production DB, so it must not. */
export function canRecordFirstPartyAnalytics(env: CapabilityEnv): boolean {
  return env.ENVIRONMENT !== 'preview';
}

/**
 * Per-IP POST limit per window. Only acceptance may raise it, so tests are not
 * throttled; a dedicated acceptance spec still exercises the limit.
 */
export function rateLimitMax(env: CapabilityEnv): number {
  if (!isAcceptance(env) || !env.RATE_LIMIT_MAX) return DEFAULT_RATE_LIMIT_MAX;
  const parsed = Number.parseInt(env.RATE_LIMIT_MAX, 10);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_RATE_LIMIT_MAX;
  return Math.min(parsed, MAX_RATE_LIMIT_OVERRIDE);
}
