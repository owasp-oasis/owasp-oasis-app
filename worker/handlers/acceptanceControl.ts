/**
 * Test-control routes for the isolated acceptance environment.
 *
 *   GET  /api/__acceptance/health    environment and stand-in service bases
 *   POST /api/__acceptance/reset     delete every row from every app table
 *   POST /api/__acceptance/personas  create a session (and role) for a test identity
 *   GET  /api/__acceptance/emails    welcome emails captured instead of sent
 *
 * These routes only exist when ENVIRONMENT=acceptance, ACCEPTANCE_CONTROL_TOKEN is
 * set to at least 32 characters, and the request carries that token in the
 * X-Acceptance-Control-Token header. Otherwise the router behaves as if they were
 * never defined: callers get the same response as any unknown path. Production and preview therefore
 * expose nothing, whatever variables they happen to hold.
 */
import type { Env } from '../types.js';
import { isAcceptance } from '../capabilities.js';
import { resolveExternalUrls } from '../externalUrls.js';
import { constantTimeStringEqual, encryptToken, jsonErr, secHeaders } from '../security.js';

export const ACCEPTANCE_PREFIX = '/api/__acceptance/';
export const ACCEPTANCE_TOKEN_HEADER = 'x-acceptance-control-token';
const MIN_TOKEN_LENGTH = 32;
const ROLES = new Set(['admin', 'moderator', 'member', 'guest']);
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
// Tables the reset must keep: migration bookkeeping and SQLite/D1 internals.
const PRESERVED_TABLE = /^(d1_migrations|sqlite_.*|_cf_.*)$/;

function json(body: unknown, status = 200, request?: Request): Response {
  const res = secHeaders(Response.json(body, { status }), request);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

export function acceptanceControlEnabled(request: Request, env: Env): boolean {
  if (!isAcceptance(env)) return false;
  const expected = env.ACCEPTANCE_CONTROL_TOKEN ?? '';
  if (expected.length < MIN_TOKEN_LENGTH) return false;
  const supplied = request.headers.get(ACCEPTANCE_TOKEN_HEADER) ?? '';
  return constantTimeStringEqual(supplied, expected);
}

/** Returns null when the request is not an enabled acceptance-control request. */
export async function handleAcceptanceControl(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(ACCEPTANCE_PREFIX)) return null;
  if (!acceptanceControlEnabled(request, env)) return null;
  const route = url.pathname.slice(ACCEPTANCE_PREFIX.length);
  const method = request.method;

  if (method === 'GET' && route === 'health') {
    const urls = resolveExternalUrls(env);
    const migrations = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'",
    ).first<{ count: number }>();
    return json({
      environment: env.ENVIRONMENT,
      github_api: urls.githubApi,
      github_web: urls.githubWeb,
      hubspot_api: urls.hubspotApi,
      welcome_email_mode: env.WELCOME_EMAIL_MODE ?? 'off',
      migrations_table: (migrations?.count ?? 0) > 0,
    }, 200, request);
  }

  if (method === 'POST' && route === 'reset') {
    const tables = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    ).all<{ name: string }>();
    const names = (tables.results ?? []).map(row => row.name).filter(name => !PRESERVED_TABLE.test(name));
    if (names.length) {
      await env.DB.batch([
        env.DB.prepare('PRAGMA defer_foreign_keys = ON'),
        ...names.map(name => env.DB.prepare(`DELETE FROM "${name.replace(/"/g, '""')}"`)),
      ]);
    }
    if (env.RATE_KV) {
      let cursor: string | undefined;
      do {
        const page = await env.RATE_KV.list({ prefix: 'rl:', cursor });
        await Promise.all(page.keys.map(key => env.RATE_KV.delete(key.name)));
        cursor = page.list_complete ? undefined : page.cursor;
      } while (cursor);
    }
    return json({ reset: true, tables: names.length }, 200, request);
  }

  if (method === 'POST' && route === 'personas') {
    let body: { login?: unknown; github_user_id?: unknown; role?: unknown; github_token?: unknown };
    try {
      body = await request.json();
    } catch {
      return jsonErr('Request body must be valid JSON.', 400, request);
    }
    const login = typeof body.login === 'string' ? body.login : '';
    const githubUserId = typeof body.github_user_id === 'number' ? body.github_user_id : NaN;
    const role = typeof body.role === 'string' ? body.role : 'member';
    if (!LOGIN_RE.test(login)) return jsonErr('login is invalid', 400, request);
    if (!Number.isSafeInteger(githubUserId) || githubUserId < 1) return jsonErr('github_user_id is invalid', 400, request);
    if (!ROLES.has(role)) return jsonErr('role is invalid', 400, request);

    const now = new Date();
    const expires = new Date(now.getTime() + 7 * 86_400_000);
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const sessionId = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    const statements = [
      env.DB.prepare(`INSERT INTO user_sessions
        (session_id, github_user_id, github_login, avatar_url, created_at, expires_at)
        VALUES (?, ?, ?, NULL, ?, ?)`)
        .bind(sessionId, githubUserId, login, now.toISOString(), expires.toISOString()),
    ];
    if (role !== 'member') {
      statements.push(env.DB.prepare(`INSERT INTO user_roles
        (github_user_id, github_login, role, assigned_by_github_user_id, created_at, updated_at)
        VALUES (?, ?, ?, NULL, ?, ?)
        ON CONFLICT(github_user_id) DO UPDATE SET github_login = excluded.github_login,
          role = excluded.role, updated_at = excluded.updated_at`)
        .bind(githubUserId, login, role, now.toISOString(), now.toISOString()));
    } else {
      statements.push(env.DB.prepare('DELETE FROM user_roles WHERE github_user_id = ?').bind(githubUserId));
    }
    await env.DB.batch(statements);

    const githubToken = typeof body.github_token === 'string' && body.github_token ? body.github_token : null;
    const encryptedToken = githubToken ? await encryptToken(env.TOKEN_ENCRYPTION_KEY, githubToken) : null;
    return json({
      login, github_user_id: githubUserId, role,
      session_id: sessionId,
      expires_at: expires.toISOString(),
      gh_token_cookie: encryptedToken,
    }, 201, request);
  }

  if (method === 'GET' && route === 'emails') {
    const rows = await env.DB.prepare(
      'SELECT id, environment, recipient, sender, subject, captured_at FROM email_outbox_capture ORDER BY id',
    ).all();
    return json({ emails: rows.results ?? [] }, 200, request);
  }

  return jsonErr('Unknown acceptance control route', 404, request);
}
