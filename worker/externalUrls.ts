/**
 * Base URLs for third-party services the Worker calls.
 *
 * Production and preview always use the real hosts. Isolated environments
 * (acceptance, test, development) may point them at stand-ins such as the
 * acceptance fake GitHub service by setting GITHUB_API_BASE, GITHUB_WEB_BASE
 * and HUBSPOT_API_BASE. Overrides are ignored in production and preview so a
 * stray variable can never redirect live traffic.
 *
 * Every Worker entry point (fetch, scheduled, each Workflow run) calls
 * configureExternalUrls(env) first. Variables are fixed per deployment, so the
 * module-level value is identical for every request an isolate serves.
 */
import type { Env } from './types.js';

export const DEFAULT_GITHUB_API = 'https://api.github.com';
export const DEFAULT_GITHUB_WEB = 'https://github.com';
export const DEFAULT_HUBSPOT_API = 'https://api.hubapi.com';

const OVERRIDABLE_ENVIRONMENTS = new Set(['acceptance', 'test', 'development']);

type UrlEnv = Pick<Partial<Env>, 'ENVIRONMENT' | 'GITHUB_API_BASE' | 'GITHUB_WEB_BASE' | 'HUBSPOT_API_BASE'>;

interface ExternalUrls {
  githubApi: string;
  githubWeb: string;
  hubspotApi: string;
}

const DEFAULTS: ExternalUrls = {
  githubApi: DEFAULT_GITHUB_API,
  githubWeb: DEFAULT_GITHUB_WEB,
  hubspotApi: DEFAULT_HUBSPOT_API,
};

let current: ExternalUrls = { ...DEFAULTS };

function normalise(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('External base URL override is not a valid URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('External base URL override must use http or https');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('External base URL override must not include a query or fragment');
  }
  return parsed.toString().replace(/\/+$/, '');
}

/** Resolve the base URLs for an environment without changing module state. */
export function resolveExternalUrls(env: UrlEnv): ExternalUrls {
  if (!OVERRIDABLE_ENVIRONMENTS.has(env.ENVIRONMENT ?? '')) return { ...DEFAULTS };
  return {
    githubApi: normalise(env.GITHUB_API_BASE, DEFAULT_GITHUB_API),
    githubWeb: normalise(env.GITHUB_WEB_BASE, DEFAULT_GITHUB_WEB),
    hubspotApi: normalise(env.HUBSPOT_API_BASE, DEFAULT_HUBSPOT_API),
  };
}

export function configureExternalUrls(env: UrlEnv): void {
  current = resolveExternalUrls(env);
}

/** Restore the real hosts. Intended for tests. */
export function resetExternalUrls(): void {
  current = { ...DEFAULTS };
}

/** GitHub REST API base, e.g. https://api.github.com */
export function githubApi(path = ''): string {
  return `${current.githubApi}${path}`;
}

/** GitHub web base used for OAuth, e.g. https://github.com */
export function githubWeb(path = ''): string {
  return `${current.githubWeb}${path}`;
}

/** HubSpot API base, e.g. https://api.hubapi.com */
export function hubspotApi(path = ''): string {
  return `${current.hubspotApi}${path}`;
}
