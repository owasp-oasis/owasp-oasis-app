/**
 * Stewardship and Maintainer Workspace demos show sample people and states.
 * Keep them to local development, the preview site, and Workers preview URLs;
 * production builds share this bundle, so the check uses the page's host.
 */
const DEMO_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', 'preview.owasp-oasis.org'])

export function demoModesAllowed(hostname: string = typeof window === 'undefined' ? '' : window.location.hostname): boolean {
  const host = hostname.toLowerCase()
  return DEMO_HOSTS.has(host) || host.endsWith('.localhost') || host.endsWith('.workers.dev')
}
