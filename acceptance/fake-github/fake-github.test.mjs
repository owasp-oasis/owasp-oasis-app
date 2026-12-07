// Run with: npm run test:fake-github   (node --test, outside the Workers Vitest pool)
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFakeGitHub } from './app.mjs';
import { ChunkedStorageStore, MemoryStore } from './stores.mjs';
import { startFakeGitHub } from './node-server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const dataset = JSON.parse(readFileSync(resolve(here, '../fixtures/github/dataset.json'), 'utf8'));
const CONTROL = 'control-token-0123456789';
const SERVER = 'server-token-fake';
const ORIGIN = 'http://fake.test';

function make(extra = {}) {
  const app = createFakeGitHub({
    dataset, store: new MemoryStore(), controlToken: CONTROL, serverToken: SERVER,
    clientId: 'client-id', clientSecret: 'client-secret', hubspotToken: 'hubspot-token', log: () => {}, ...extra,
  });
  const call = (path, { method = 'GET', token = SERVER, body, headers = {} } = {}) => app.fetch(new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }));
  const control = (route, { method = 'POST', body } = {}) => call(`/__control/${route}`, {
    method, token: null, body, headers: { 'x-control-token': CONTROL },
  });
  const tokenFor = async (login) => (await (await control('tokens', { body: { login } })).json()).token;
  const writes = async () => (await (await control('writes', { method: 'GET' })).json()).writes;
  return { app, call, control, tokenFor, writes };
}

describe('dataset', () => {
  it('has personas, repos with upstream parents, pulls and comments', () => {
    assert.equal(dataset.personas.length, 5);
    assert.ok(dataset.repos.every(repo => repo.parent?.html_url));
    assert.ok(dataset.pulls.length >= 10);
    assert.ok(dataset.comments.some(comment => /Validation summary/.test(comment.body)));
  });
});

describe('reads', () => {
  it('lists org repos with GitHub-style pagination and Link headers', async () => {
    const { call } = make();
    const first = await call('/orgs/owasp-oasis/repos?type=public&per_page=2&page=1');
    assert.equal(first.status, 200);
    assert.equal((await first.json()).length, 2);
    assert.match(first.headers.get('link'), /page=2>; rel="next"/);
    const second = await call('/orgs/owasp-oasis/repos?type=public&per_page=2&page=2');
    assert.equal((await second.json()).length, 2);
    assert.doesNotMatch(second.headers.get('link'), /rel="next"/);
    const all = await (await call('/orgs/owasp-oasis/repos?type=public&per_page=100&page=1')).json();
    assert.equal(all.length, dataset.repos.length);
    assert.equal((await (await call('/orgs/owasp-oasis/repos?per_page=100&page=2')).json()).length, 0);
  });

  it('serves repo detail with the upstream parent, and the upstream repo itself', async () => {
    const { call } = make();
    const repo = await (await call('/repos/owasp-oasis/flask')).json();
    assert.equal(repo.parent.html_url, dataset.repos.find(r => r.name === 'flask').parent.html_url);
    const upstream = await (await call(`/repos/${repo.parent.full_name}`)).json();
    assert.equal(upstream.default_branch, 'main');
  });

  it('serves pulls by state, PR detail, files and comments', async () => {
    const { call } = make();
    const open = await (await call('/repos/owasp-oasis/flask/pulls?state=open&sort=updated&direction=desc&per_page=100&page=1')).json();
    const closed = await (await call('/repos/owasp-oasis/flask/pulls?state=closed&per_page=100&page=1')).json();
    const fixture = dataset.pulls.filter(pr => pr.repo === 'owasp-oasis/flask');
    assert.equal(open.length + closed.length, fixture.length);
    const pr = fixture[0];
    const detail = await (await call(`/repos/owasp-oasis/flask/pulls/${pr.number}`)).json();
    assert.equal(detail.head.sha, pr.head.sha);
    assert.equal(detail.user.login, pr.user);
    assert.equal(typeof detail.additions, 'number');
    const files = await (await call(`/repos/owasp-oasis/flask/pulls/${pr.number}/files?per_page=100&page=1`)).json();
    assert.equal(files[0].patch.length > 0, true);
    const comments = await (await call(`/repos/owasp-oasis/flask/issues/${pr.number}/comments?per_page=100&page=1`)).json();
    assert.equal(comments.length, 2);
    const reactions = await (await call(`/repos/owasp-oasis/flask/issues/comments/${comments[0].id}/reactions?per_page=100&page=1`)).json();
    assert.equal(reactions[0].content, '+1');
  });

  it('reports upstream merge status by commit SHA', async () => {
    const { call } = make();
    const repo = dataset.repos.find(r => r.name === 'flask');
    const prs = dataset.pulls.filter(pr => pr.repo === 'owasp-oasis/flask');
    assert.equal((await call(`/repos/${repo.parent.full_name}/commits/${prs[0].head.sha}`)).status, 200);
    assert.notEqual((await call(`/repos/${repo.parent.full_name}/commits/${prs[1].head.sha}`)).status, 200);
  });

  it('serves users and 404s unknown ones', async () => {
    const { call } = make();
    const user = await (await call('/users/acc-member')).json();
    assert.equal(user.id, 910004);
    assert.equal((await call('/users/nobody-here')).status, 404);
  });

  it('rejects unknown bearer tokens with 401', async () => {
    const { call } = make();
    assert.equal((await call('/user', { token: 'not-a-token' })).status, 401);
  });
});

describe('OAuth', () => {
  it('signs in as the fake_github_login cookie when there is no login_hint', async () => {
    const { call } = make();
    const authorize = await call('/login/oauth/authorize?client_id=client-id&redirect_uri=http%3A%2F%2Fapp.test%2Fcb&state=s', { token: null, headers: { cookie: 'other=1; fake_github_login=acc-moderator' } });
    const code = new URL(authorize.headers.get('location')).searchParams.get('code');
    const { access_token: token } = await (await call('/login/oauth/access_token', { method: 'POST', token: null, body: { client_id: 'client-id', client_secret: 'client-secret', code } })).json();
    assert.equal((await (await call('/user', { token })).json()).login, 'acc-moderator');
  });

  it('runs the authorize → access_token → /user round trip', async () => {
    const { call } = make();
    const authorize = await call('/login/oauth/authorize?client_id=client-id&redirect_uri=http%3A%2F%2Fapp.test%2Fapi%2Fauth%2Fcallback&state=abc&login_hint=acc-admin', { token: null });
    assert.equal(authorize.status, 302);
    const location = new URL(authorize.headers.get('location'));
    assert.equal(location.origin + location.pathname, 'http://app.test/api/auth/callback');
    assert.equal(location.searchParams.get('state'), 'abc');
    const exchange = await (await call('/login/oauth/access_token', {
      method: 'POST', token: null,
      body: { client_id: 'client-id', client_secret: 'client-secret', code: location.searchParams.get('code') },
    })).json();
    assert.ok(exchange.access_token);
    const me = await (await call('/user', { token: exchange.access_token })).json();
    assert.equal(me.login, 'acc-admin');
    const emails = await (await call('/user/emails', { token: exchange.access_token })).json();
    assert.deepEqual(emails[0], { email: 'acc-admin@acceptance.invalid', primary: true, verified: true, visibility: 'private' });
  });

  it('refuses reused codes, wrong secrets and unknown clients', async () => {
    const { call } = make();
    const authorize = await call('/login/oauth/authorize?client_id=client-id&redirect_uri=http%3A%2F%2Fapp.test%2Fcb', { token: null });
    const code = new URL(authorize.headers.get('location')).searchParams.get('code');
    const wrongSecret = await (await call('/login/oauth/access_token', { method: 'POST', token: null, body: { client_id: 'client-id', client_secret: 'nope', code } })).json();
    assert.equal(wrongSecret.error, 'incorrect_client_credentials');
    const ok = await (await call('/login/oauth/access_token', { method: 'POST', token: null, body: { client_id: 'client-id', client_secret: 'client-secret', code } })).json();
    assert.ok(ok.access_token);
    const reused = await (await call('/login/oauth/access_token', { method: 'POST', token: null, body: { client_id: 'client-id', client_secret: 'client-secret', code } })).json();
    assert.equal(reused.error, 'bad_verification_code');
    assert.equal((await call('/login/oauth/authorize?client_id=other&redirect_uri=http%3A%2F%2Fapp.test%2Fcb', { token: null })).status, 400);
  });
});

describe('writes are applied and recorded', () => {
  let fake;
  beforeEach(() => { fake = make(); });

  it('issue comments and reactions', async () => {
    const token = await fake.tokenFor('acc-member');
    const pr = dataset.pulls[0];
    const [owner, repo] = pr.repo.split('/');
    const created = await fake.call(`/repos/${owner}/${repo}/issues/${pr.number}/comments`, { method: 'POST', token, body: { body: 'hello' } });
    assert.equal(created.status, 201);
    const comment = await created.json();
    const reaction = await fake.call(`/repos/${owner}/${repo}/issues/comments/${comment.id}/reactions`, { method: 'POST', token, body: { content: 'heart' } });
    assert.equal(reaction.status, 201);
    const listed = await (await fake.call(`/repos/${owner}/${repo}/issues/${pr.number}/comments?per_page=100&page=1`)).json();
    assert.ok(listed.some(item => item.id === comment.id && item.user.login === 'acc-member'));
    const writes = await fake.writes();
    assert.deepEqual(writes.map(write => write.action), ['create_comment', 'create_reaction']);
    assert.equal(writes[0].login, 'acc-member');
  });

  it('stars, unstars and star checks', async () => {
    const token = await fake.tokenFor('acc-newcomer');
    assert.equal((await fake.call('/user/starred/owasp-oasis/owasp-oasis-app', { token })).status, 404);
    assert.equal((await fake.call('/user/starred/owasp-oasis/owasp-oasis-app', { method: 'PUT', token })).status, 204);
    assert.equal((await fake.call('/user/starred/owasp-oasis/owasp-oasis-app', { token })).status, 204);
    assert.equal((await fake.call('/user/starred/owasp-oasis/owasp-oasis-app', { method: 'DELETE', token })).status, 204);
    assert.deepEqual((await fake.writes()).map(write => write.action), ['star', 'unstar']);
  });

  it('feedback issues on the app repository', async () => {
    const res = await fake.call('/repos/owasp-oasis/owasp-oasis-app/issues', { method: 'POST', body: { title: '[Bug] Preview site feedback', body: 'x', labels: ['preview-feedback'] } });
    assert.equal(res.status, 201);
    const [write] = await fake.writes();
    assert.equal(write.action, 'create_issue');
    assert.deepEqual(write.labels, ['preview-feedback']);
  });

  it('upstream PR creation, reviews and merge via scenario', async () => {
    const token = await fake.tokenFor('acc-admin');
    const repo = dataset.repos.find(r => r.name === 'react');
    const upstream = repo.parent.full_name;
    const created = await fake.call(`/repos/${upstream}/pulls`, { method: 'POST', token, body: { title: 't', body: 'b', head: 'owasp-oasis:oasis-fix-1', base: 'main' } });
    assert.equal(created.status, 201);
    const pr = await created.json();
    await fake.control('scenario', { body: { op: 'add_review', upstream, number: pr.number, state: 'APPROVED', merge: true } });
    const detail = await (await fake.call(`/repos/${upstream}/pulls/${pr.number}`)).json();
    assert.ok(detail.merged_at);
    const reviews = await (await fake.call(`/repos/${upstream}/pulls/${pr.number}/reviews`)).json();
    assert.equal(reviews[0].state, 'APPROVED');
  });

  it('closing a pull request', async () => {
    const pr = dataset.pulls.find(candidate => candidate.state === 'open');
    const [owner, repo] = pr.repo.split('/');
    const res = await fake.call(`/repos/${owner}/${repo}/pulls/${pr.number}`, { method: 'PATCH', body: { state: 'closed' } });
    assert.equal((await res.json()).state, 'closed');
    assert.equal((await fake.writes())[0].action, 'update_pull');
  });

  it('HubSpot contact lookup, create, conflict and update', async () => {
    const hs = (path, method = 'GET', body) => fake.call(`/hubspot${path}`, { method, token: 'hubspot-token', body });
    assert.equal((await hs('/crm/v3/objects/contacts/new%40x.test?idProperty=email')).status, 404);
    assert.equal((await hs('/crm/v3/objects/contacts', 'POST', { properties: { email: 'new@x.test' } })).status, 201);
    assert.equal((await hs('/crm/v3/objects/contacts', 'POST', { properties: { email: 'new@x.test' } })).status, 409);
    assert.equal((await hs('/crm/v3/objects/contacts/new%40x.test?idProperty=email', 'PATCH', { properties: { welcome_email_sent_date: '2026-12-04' } })).status, 200);
    const read = await (await hs('/crm/v3/objects/contacts/new%40x.test?idProperty=email&properties=welcome_email_sent_date')).json();
    assert.equal(read.properties.welcome_email_sent_date, '2026-12-04');
    assert.equal((await fake.call('/hubspot/crm/v3/objects/contacts', { method: 'POST', token: 'wrong', body: {} })).status, 401);
  });

  it('writes without a user token are refused', async () => {
    const pr = dataset.pulls[0];
    const res = await fake.call(`/repos/${pr.repo}/issues/${pr.number}/comments`, { method: 'POST', token: null, body: { body: 'x' } });
    assert.equal(res.status, 401);
  });
});

describe('control API', () => {
  it('requires the control token', async () => {
    const { call } = make();
    assert.equal((await call('/__control/writes', { token: null })).status, 403);
    assert.equal((await call('/__control/reset', { method: 'POST', token: null, headers: { 'x-control-token': 'wrong' } })).status, 403);
  });

  it('reset restores the fixture', async () => {
    const fake = make();
    await fake.call('/repos/owasp-oasis/owasp-oasis-app/issues', { method: 'POST', body: { title: 'x' } });
    await fake.control('scenario', { body: { op: 'add_pr', repo: 'flask' } });
    await fake.control('reset');
    assert.deepEqual(await fake.writes(), []);
    const all = await (await fake.call('/repos/owasp-oasis/flask/pulls?state=all&per_page=100&page=1')).json();
    assert.equal(all.length, dataset.pulls.filter(pr => pr.repo === 'owasp-oasis/flask').length);
  });

  it('scenario adds PRs and comments that reads then return', async () => {
    const fake = make();
    const applied = await (await fake.control('scenario', { body: { ops: [
      { op: 'add_pr', repo: 'express', title: 'High severity CWE-89 (SQL Injection) in lib/db.js:1' },
    ] } })).json();
    const number = applied.applied[0].number;
    await fake.control('scenario', { body: { op: 'add_comment', repo: 'express', number, user: 'acc-moderator', body: '**Validation summary:**\n| Decision | Reject |' } });
    const open = await (await fake.call('/repos/owasp-oasis/express/pulls?state=open&per_page=100&page=1')).json();
    assert.ok(open.some(pr => pr.number === number));
    const comments = await (await fake.call(`/repos/owasp-oasis/express/issues/${number}/comments`)).json();
    assert.equal(comments[0].user.login, 'acc-moderator');
    assert.equal((await fake.control('scenario', { body: { op: 'nope' } })).status, 400);
  });

  it('injects failures for a bounded number of calls', async () => {
    const fake = make();
    await fake.control('fail', { body: { route: '^/orgs/owasp-oasis/repos', status: 502, count: 2 } });
    assert.equal((await fake.call('/orgs/owasp-oasis/repos')).status, 502);
    assert.equal((await fake.call('/orgs/owasp-oasis/repos')).status, 502);
    assert.equal((await fake.call('/orgs/owasp-oasis/repos')).status, 200);
    assert.equal((await fake.control('fail', { body: { route: '(', status: 500 } })).status, 400);
  });

  it('reports unimplemented routes as 404 and lists them', async () => {
    const fake = make();
    const res = await fake.call('/repos/owasp-oasis/flask/branches');
    assert.equal(res.status, 404);
    const body = await (await fake.control('writes', { method: 'GET' })).json();
    assert.deepEqual(body.unhandled, [{ method: 'GET', path: '/repos/owasp-oasis/flask/branches' }]);
  });
});

describe('ChunkedStorageStore', () => {
  it('round-trips large state across chunks and drops stale chunks', async () => {
    const map = new Map();
    const storage = {
      async get(key) { return Array.isArray(key) ? new Map(key.map(k => [k, map.get(k)])) : map.get(key); },
      async put(entries) { for (const [k, v] of Object.entries(entries)) map.set(k, v); },
      async delete(keys) { for (const k of keys) map.delete(k); },
    };
    const store = new ChunkedStorageStore(storage);
    assert.equal(await store.load(), null);
    const big = { blob: 'x'.repeat(250_000) };
    await store.save(big);
    assert.equal(map.get('state:chunks'), 3);
    assert.deepEqual(await store.load(), big);
    await store.save({ small: true });
    assert.equal(map.get('state:chunks'), 1);
    assert.equal(map.has('state:2'), false);
    assert.deepEqual(await store.load(), { small: true });
  });
});

describe('Node server', () => {
  let server; let origin;
  before(async () => {
    ({ server, origin } = await startFakeGitHub({ port: 0, controlToken: CONTROL, serverToken: SERVER }));
  });
  after(() => server.close());

  it('serves health, reads and writes over real HTTP', async () => {
    assert.equal((await fetch(`${origin}/__health`)).status, 200);
    const repos = await fetch(`${origin}/orgs/owasp-oasis/repos?per_page=100&page=1`, { headers: { authorization: `Bearer ${SERVER}` } });
    assert.equal((await repos.json()).length, dataset.repos.length);
    const issue = await fetch(`${origin}/repos/owasp-oasis/owasp-oasis-app/issues`, {
      method: 'POST', headers: { authorization: `Bearer ${SERVER}`, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'over http' }),
    });
    assert.equal(issue.status, 201);
    const writes = await (await fetch(`${origin}/__control/writes`, { headers: { 'x-control-token': CONTROL } })).json();
    assert.equal(writes.writes[0].title, 'over http');
  });
});
