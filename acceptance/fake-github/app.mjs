/**
 * Fake GitHub (REST + OAuth) and HubSpot service for OASIS acceptance tests.
 *
 * One fetch handler that runs under Node (node-server.mjs) and as a Cloudflare
 * Worker (worker.mjs). It serves only what the OASIS Worker calls (see README),
 * applies writes to its own state, and records every write so tests can assert
 * on side effects without touching real GitHub or HubSpot.
 *
 * Point the app at it with GITHUB_API_BASE=<origin>, GITHUB_WEB_BASE=<origin>
 * and HUBSPOT_API_BASE=<origin>/hubspot (ENVIRONMENT=acceptance only).
 */

/** @typedef {{ load(): Promise<any|null>, save(state: any): Promise<void> }} Store */

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };
const REACTIONS = new Set(['+1', '-1', 'laugh', 'confused', 'heart', 'hooray', 'rocket', 'eyes']);

export function initialState(dataset) {
  const users = {};
  for (const user of dataset.users) users[user.login.toLowerCase()] = { ...user };
  const pulls = {};
  for (const pr of dataset.pulls) pulls[`${pr.repo}#${pr.number}`] = structuredClone(pr);
  const upstreamPulls = {};
  const comments = {};
  for (const comment of dataset.comments) comments[comment.id] = structuredClone(comment);
  const repos = {};
  for (const repo of dataset.repos) repos[repo.full_name.toLowerCase()] = structuredClone(repo);
  const upstreams = {};
  for (const upstream of dataset.upstreams) upstreams[upstream.full_name.toLowerCase()] = structuredClone(upstream);
  return {
    org: dataset.org,
    serverUser: dataset.server_user,
    users, repos, upstreams, pulls, upstreamPulls, comments,
    issues: [],
    stars: {},
    tokens: {},
    oauthCodes: {},
    hubspotContacts: {},
    writes: [],
    unhandled: [],
    failures: [],
    nextId: 8_000_000_000,
  };
}

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
const notFound = () => json({ message: 'Not Found', documentation_url: 'https://docs.github.com/rest' }, 404);
const empty = (status = 204) => new Response(null, { status });

function bearer(request) {
  const value = request.headers.get('authorization') ?? '';
  const match = /^(?:Bearer|token)\s+(.+)$/i.exec(value);
  return match ? match[1].trim() : null;
}

function paginate(request, items) {
  const url = new URL(request.url);
  const perPage = Math.min(Math.max(Number.parseInt(url.searchParams.get('per_page') ?? '30', 10) || 30, 1), 100);
  const page = Math.max(Number.parseInt(url.searchParams.get('page') ?? '1', 10) || 1, 1);
  const last = Math.max(Math.ceil(items.length / perPage), 1);
  const slice = items.slice((page - 1) * perPage, page * perPage);
  const link = (target, rel) => {
    const next = new URL(url);
    next.searchParams.set('per_page', String(perPage));
    next.searchParams.set('page', String(target));
    return `<${next.toString()}>; rel="${rel}"`;
  };
  const links = [];
  if (page < last) links.push(link(page + 1, 'next'), link(last, 'last'));
  if (page > 1) links.push(link(1, 'first'), link(page - 1, 'prev'));
  return json(slice, 200, links.length ? { link: links.join(', ') } : {});
}

function userObject(state, login) {
  const user = state.users[String(login).toLowerCase()];
  if (!user) return { login, id: 0, type: 'User', avatar_url: '' };
  return { login: user.login, id: user.id, type: user.type, avatar_url: user.avatar_url };
}

function prObject(state, pr, origin) {
  return {
    id: pr.id,
    number: pr.number,
    title: pr.title,
    state: pr.state,
    html_url: `https://github.com/${pr.repo}/pull/${pr.number}`,
    url: `${origin}/repos/${pr.repo}/pulls/${pr.number}`,
    body: pr.body,
    user: userObject(state, pr.user),
    head: { sha: pr.head.sha, ref: pr.head.ref, repo: { full_name: pr.head.repo_full_name } },
    base: { ref: 'main', repo: { full_name: pr.repo } },
    merged_at: pr.merged_at ?? null,
    created_at: pr.created_at,
    updated_at: pr.updated_at,
    additions: pr.files.reduce((sum, file) => sum + file.additions, 0),
    deletions: pr.files.reduce((sum, file) => sum + file.deletions, 0),
    changed_files: pr.files.length,
  };
}

function commentObject(state, comment, origin) {
  return {
    id: comment.id,
    body: comment.body,
    user: userObject(state, comment.user),
    created_at: comment.created_at,
    updated_at: comment.created_at,
    html_url: `https://github.com/${comment.repo}/pull/${comment.number}#issuecomment-${comment.id}`,
    url: `${origin}/repos/${comment.repo}/issues/comments/${comment.id}`,
  };
}

function record(state, entry) {
  state.writes.push({ seq: state.writes.length + 1, at: new Date().toISOString(), ...entry });
}

/**
 * @param {{ dataset: any, store: Store, controlToken: string, serverToken: string,
 *           clientId?: string, clientSecret?: string, hubspotToken?: string,
 *           log?: (event: object) => void }} options
 */
export function createFakeGitHub(options) {
  const { dataset, store, controlToken, serverToken } = options;
  if (!controlToken || controlToken.length < 16) throw new Error('controlToken must be at least 16 characters');
  if (!serverToken) throw new Error('serverToken is required');
  const log = options.log ?? (event => console.warn(JSON.stringify(event)));

  async function loadState() {
    return (await store.load()) ?? initialState(dataset);
  }

  function identify(state, request) {
    const token = bearer(request);
    if (!token) return { token: null, login: null };
    if (token === serverToken) return { token, login: state.serverUser };
    const login = state.tokens[token];
    return { token, login: login ?? null, unknown: !login };
  }

  function mintToken(state, login) {
    const token = `gho_fake_${crypto.randomUUID().replace(/-/g, '')}`;
    state.tokens[token] = state.users[login.toLowerCase()]?.login ?? login;
    return token;
  }

  async function handleControl(request, url, state) {
    if (request.headers.get('x-control-token') !== controlToken) return { response: json({ message: 'Forbidden' }, 403) };
    const route = url.pathname.slice('/__control/'.length);
    const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};

    if (request.method === 'GET' && route === 'writes') {
      const since = Number.parseInt(url.searchParams.get('since') ?? '0', 10) || 0;
      return { response: json({ writes: state.writes.filter(write => write.seq > since), unhandled: state.unhandled }) };
    }
    if (request.method === 'GET' && route === 'state') {
      return { response: json(state) };
    }
    if (request.method === 'POST' && route === 'reset') {
      return { response: json({ reset: true }), next: initialState(dataset) };
    }
    if (request.method === 'POST' && route === 'tokens') {
      const login = typeof body.login === 'string' ? body.login : '';
      if (!state.users[login.toLowerCase()]) return { response: json({ message: 'Unknown user' }, 400) };
      const token = mintToken(state, login);
      return { response: json({ login, token }, 201), next: state };
    }
    if (request.method === 'POST' && route === 'fail') {
      if (typeof body.route !== 'string' || !Number.isInteger(body.status)) {
        return { response: json({ message: 'route (regex string) and status (integer) are required' }, 400) };
      }
      try { new RegExp(body.route); } catch { return { response: json({ message: 'route is not a valid regex' }, 400) }; }
      state.failures.push({
        route: body.route, method: typeof body.method === 'string' ? body.method.toUpperCase() : null,
        status: body.status, remaining: Number.isInteger(body.count) ? body.count : null,
      });
      return { response: json({ failures: state.failures }, 201), next: state };
    }
    if (request.method === 'POST' && route === 'scenario') {
      const ops = Array.isArray(body) ? body : Array.isArray(body.ops) ? body.ops : [body];
      try {
        const results = ops.map(op => applyScenario(state, op));
        return { response: json({ applied: results }), next: state };
      } catch (error) {
        return { response: json({ message: error.message }, 400) };
      }
    }
    return { response: json({ message: 'Unknown control route' }, 404) };
  }

  function applyScenario(state, op) {
    const pullKey = (repo, number) => `${repo.includes('/') ? repo : `${state.org}/${repo}`}#${number}`;
    const now = new Date().toISOString();
    switch (op?.op) {
      case 'add_user': {
        if (!op.login || !Number.isInteger(op.id)) throw new Error('add_user needs login and id');
        state.users[op.login.toLowerCase()] = {
          login: op.login, id: op.id, type: op.type ?? 'User', name: op.name ?? op.login,
          email: op.email ?? null, avatar_url: `https://avatars.acceptance.invalid/u/${op.id}`,
        };
        return { op: op.op, login: op.login };
      }
      case 'add_pr': {
        const repo = `${state.org}/${op.repo}`;
        if (!state.repos[repo.toLowerCase()]) throw new Error(`Unknown repo ${op.repo}`);
        const numbers = Object.values(state.pulls).filter(pr => pr.repo === repo).map(pr => pr.number);
        const number = op.number ?? (Math.max(0, ...numbers) + 1);
        const id = ++state.nextId;
        state.pulls[pullKey(repo, number)] = {
          id, repo, number, title: op.title ?? `Medium severity CWE-79 (XSS) in src/new_${number}.js:1`,
          state: 'open', user: op.user ?? 'appsecai-app[bot]',
          body: op.body ?? '## TL;DR\n\nScenario PR.\n\n## What SAST Found\n\nScenario.',
          head: { sha: op.head_sha ?? crypto.randomUUID().replace(/-/g, '').padEnd(40, '0').slice(0, 40),
            ref: `oasis-fix-${number}`, repo_full_name: repo },
          merged_at: null, created_at: op.created_at ?? now, updated_at: op.updated_at ?? now,
          files: op.files ?? [{ filename: `src/new_${number}.js`, status: 'added', additions: 1, deletions: 0, changes: 1, patch: '@@ -0,0 +1 @@\n+safe()' }],
          reviews: [],
        };
        return { op: op.op, id, number };
      }
      case 'update_pr': {
        const pr = state.pulls[pullKey(op.repo, op.number)];
        if (!pr) throw new Error(`Unknown PR ${op.repo}#${op.number}`);
        Object.assign(pr, op.patch ?? {}, { updated_at: op.patch?.updated_at ?? now });
        return { op: op.op, id: pr.id };
      }
      case 'delete_pr': {
        const key = pullKey(op.repo, op.number);
        if (!state.pulls[key]) throw new Error(`Unknown PR ${op.repo}#${op.number}`);
        delete state.pulls[key];
        return { op: op.op };
      }
      case 'merge_upstream': {
        const pr = state.pulls[pullKey(op.repo, op.number)];
        if (!pr) throw new Error(`Unknown PR ${op.repo}#${op.number}`);
        const repo = state.repos[pr.repo.toLowerCase()];
        const upstream = state.upstreams[repo.parent.full_name.toLowerCase()];
        if (!upstream.commits.includes(pr.head.sha)) upstream.commits.push(pr.head.sha);
        pr.updated_at = now;
        return { op: op.op, sha: pr.head.sha };
      }
      case 'add_comment': {
        const pr = state.pulls[pullKey(op.repo, op.number)];
        if (!pr) throw new Error(`Unknown PR ${op.repo}#${op.number}`);
        const id = ++state.nextId;
        state.comments[id] = {
          id, repo: pr.repo, number: pr.number, user: op.user ?? 'acc-member',
          body: op.body ?? '', created_at: op.created_at ?? now, reactions: [],
        };
        pr.updated_at = now;
        return { op: op.op, id };
      }
      case 'add_reaction': {
        const comment = state.comments[op.comment_id];
        if (!comment) throw new Error(`Unknown comment ${op.comment_id}`);
        comment.reactions.push({ user: op.user ?? 'acc-member', content: op.content ?? '+1' });
        return { op: op.op };
      }
      case 'add_review': {
        const pr = state.upstreamPulls[`${op.upstream}#${op.number}`];
        if (!pr) throw new Error(`Unknown upstream PR ${op.upstream}#${op.number}`);
        pr.reviews.push({
          id: ++state.nextId, user: op.user ?? 'upstream-maintainer', state: op.state ?? 'APPROVED',
          html_url: `https://github.com/${op.upstream}/pull/${op.number}#review`, submitted_at: now,
        });
        if (op.merge) { pr.merged_at = now; pr.state = 'closed'; }
        pr.updated_at = now;
        return { op: op.op };
      }
      case 'remove_repo': {
        delete state.repos[`${state.org}/${op.repo}`.toLowerCase()];
        return { op: op.op };
      }
      default:
        throw new Error(`Unknown scenario op ${JSON.stringify(op?.op)}`);
    }
  }

  function matchFailure(state, request, url) {
    const target = `${url.pathname}${url.search}`;
    const index = state.failures.findIndex(failure =>
      (!failure.method || failure.method === request.method) && new RegExp(failure.route).test(target));
    if (index < 0) return null;
    const failure = state.failures[index];
    if (failure.remaining !== null) {
      failure.remaining -= 1;
      if (failure.remaining <= 0) state.failures.splice(index, 1);
    }
    return json({ message: `Injected failure ${failure.status}` }, failure.status);
  }

  async function handleHubSpot(request, url, state) {
    if (options.hubspotToken && bearer(request) !== options.hubspotToken) {
      return { response: json({ status: 'error', category: 'INVALID_AUTHENTICATION' }, 401) };
    }
    const path = url.pathname.slice('/hubspot'.length);
    if (path === '/crm/v3/objects/contacts' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const email = String(body?.properties?.email ?? '').toLowerCase();
      if (!email) return { response: json({ status: 'error', message: 'email required' }, 400) };
      if (state.hubspotContacts[email]) return { response: json({ status: 'error', category: 'CONFLICT' }, 409) };
      state.hubspotContacts[email] = { id: String(++state.nextId), properties: { ...body.properties } };
      record(state, { service: 'hubspot', action: 'create_contact', email, properties: body.properties });
      return { response: json(state.hubspotContacts[email], 201), next: state };
    }
    const match = /^\/crm\/v3\/objects\/contacts\/([^/]+)$/.exec(path);
    if (match) {
      const email = decodeURIComponent(match[1]).toLowerCase();
      const contact = state.hubspotContacts[email];
      if (request.method === 'GET') {
        if (!contact) return { response: json({ status: 'error', category: 'OBJECT_NOT_FOUND' }, 404) };
        const wanted = url.searchParams.get('properties')?.split(',') ?? null;
        const properties = wanted
          ? Object.fromEntries(wanted.map(key => [key, contact.properties[key] ?? null]))
          : contact.properties;
        return { response: json({ id: contact.id, properties }) };
      }
      if (request.method === 'PATCH') {
        if (!contact) return { response: json({ status: 'error', category: 'OBJECT_NOT_FOUND' }, 404) };
        const body = await request.json().catch(() => ({}));
        Object.assign(contact.properties, body.properties ?? {});
        record(state, { service: 'hubspot', action: 'update_contact', email, properties: body.properties ?? {} });
        return { response: json(contact), next: state };
      }
    }
    return null;
  }

  async function handleOAuth(request, url, state) {
    if (request.method === 'GET' && url.pathname === '/login/oauth/authorize') {
      const redirectUri = url.searchParams.get('redirect_uri');
      const clientId = url.searchParams.get('client_id');
      if (!redirectUri) return { response: json({ message: 'redirect_uri required' }, 400) };
      if (options.clientId && clientId !== options.clientId) return { response: json({ message: 'unknown client_id' }, 400) };
      // Who is "signed in to GitHub": login_hint, else the fake_github_login cookie
      // (set by browser tests on the fake's origin), else acc-member.
      const cookieLogin = /(?:^|;\s*)fake_github_login=([^;]+)/.exec(request.headers.get('cookie') ?? '')?.[1];
      const login = url.searchParams.get('login_hint') ?? (cookieLogin ? decodeURIComponent(cookieLogin) : 'acc-member');
      if (!state.users[login.toLowerCase()]) return { response: json({ message: `unknown login_hint ${login}` }, 400) };
      const code = crypto.randomUUID();
      state.oauthCodes[code] = { login, clientId, redirectUri };
      const target = new URL(redirectUri);
      target.searchParams.set('code', code);
      const stateParam = url.searchParams.get('state');
      if (stateParam) target.searchParams.set('state', stateParam);
      return { response: new Response(null, { status: 302, headers: { location: target.toString() } }), next: state };
    }
    if (request.method === 'POST' && url.pathname === '/login/oauth/access_token') {
      const type = request.headers.get('content-type') ?? '';
      const body = type.includes('application/json')
        ? await request.json().catch(() => ({}))
        : Object.fromEntries(new URLSearchParams(await request.text()));
      if (options.clientSecret && body.client_secret !== options.clientSecret) {
        return { response: json({ error: 'incorrect_client_credentials' }) };
      }
      const grant = state.oauthCodes[body.code];
      if (!grant || (options.clientId && body.client_id !== options.clientId)) {
        return { response: json({ error: 'bad_verification_code' }) };
      }
      delete state.oauthCodes[body.code];
      const token = mintToken(state, grant.login);
      record(state, { service: 'github', action: 'oauth_token', login: grant.login });
      return { response: json({ access_token: token, token_type: 'bearer', scope: 'public_repo,user:email' }), next: state };
    }
    return null;
  }

  async function handleGitHub(request, url, state) {
    const origin = url.origin;
    const method = request.method;
    const path = url.pathname.replace(/\/+$/, '');
    const who = identify(state, request);
    if (who.unknown) return { response: json({ message: 'Bad credentials' }, 401) };
    const requireUser = () => (who.login ? null : json({ message: 'Requires authentication' }, 401));
    let m;

    if (method === 'GET' && path === '/user') {
      return { response: requireUser() ?? json({ ...userObject(state, who.login), name: state.users[who.login.toLowerCase()]?.name ?? null }) };
    }
    if (method === 'GET' && path === '/user/emails') {
      const denied = requireUser(); if (denied) return { response: denied };
      const user = state.users[who.login.toLowerCase()];
      return { response: json(user?.email ? [{ email: user.email, primary: true, verified: true, visibility: 'private' }] : []) };
    }
    if ((m = /^\/users\/([^/]+)$/.exec(path)) && method === 'GET') {
      const user = state.users[decodeURIComponent(m[1]).toLowerCase()];
      return { response: user ? json({ ...userObject(state, user.login), name: user.name }) : notFound() };
    }
    if ((m = /^\/user\/starred\/([^/]+)\/([^/]+)$/.exec(path))) {
      const denied = requireUser(); if (denied) return { response: denied };
      const full = `${m[1]}/${m[2]}`.toLowerCase();
      const starred = new Set(state.stars[who.login] ?? []);
      if (method === 'GET') return { response: starred.has(full) ? empty() : notFound() };
      if (method === 'PUT') {
        starred.add(full); state.stars[who.login] = [...starred];
        record(state, { service: 'github', action: 'star', login: who.login, repo: full });
        return { response: empty(), next: state };
      }
      if (method === 'DELETE') {
        starred.delete(full); state.stars[who.login] = [...starred];
        record(state, { service: 'github', action: 'unstar', login: who.login, repo: full });
        return { response: empty(), next: state };
      }
    }
    if ((m = /^\/orgs\/([^/]+)\/repos$/.exec(path)) && method === 'GET') {
      if (m[1].toLowerCase() !== state.org) return { response: notFound() };
      const repos = Object.values(state.repos).sort((a, b) => a.id - b.id)
        .map(({ parent, ...repo }) => ({ ...repo, private: false, html_url: `https://github.com/${repo.full_name}` }));
      return { response: paginate(request, repos) };
    }

    m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
    if (!m) return null;
    const full = `${m[1]}/${m[2]}`;
    const rest = m[3] ?? '';
    const repo = state.repos[full.toLowerCase()];
    const upstream = state.upstreams[full.toLowerCase()];

    if (rest === '' && method === 'GET') {
      if (repo) return { response: json({ ...repo, private: false, html_url: `https://github.com/${repo.full_name}` }) };
      if (upstream) return { response: json({ full_name: upstream.full_name, default_branch: upstream.default_branch, fork: false, private: false }) };
      return { response: notFound() };
    }
    if (rest === '/languages' && method === 'GET') {
      return { response: repo ? json(repo.language ? { [repo.language]: 1000 } : {}) : notFound() };
    }
    if ((m = /^\/commits\/([0-9a-f]{7,40})$/.exec(rest)) && method === 'GET') {
      if (!upstream && !repo) return { response: notFound() };
      const commits = upstream?.commits ?? Object.values(state.pulls).filter(pr => pr.repo === full).map(pr => pr.head.sha);
      return { response: commits.includes(m[1]) ? json({ sha: m[1] }) : json({ message: 'No commit found for SHA' }, 422) };
    }
    if (rest === '/pulls' && method === 'GET' && repo) {
      const wanted = url.searchParams.get('state') ?? 'open';
      const direction = url.searchParams.get('direction') === 'asc' ? 1 : -1;
      const list = Object.values(state.pulls)
        .filter(pr => pr.repo.toLowerCase() === full.toLowerCase() && (wanted === 'all' || pr.state === wanted))
        .sort((a, b) => direction * a.updated_at.localeCompare(b.updated_at) || a.number - b.number)
        .map(pr => prObject(state, pr, origin));
      return { response: paginate(request, list) };
    }
    if (rest === '/pulls' && method === 'POST' && upstream) {
      const denied = requireUser(); if (denied) return { response: denied };
      const body = await request.json().catch(() => ({}));
      if (!body.title || !body.head || !body.base) return { response: json({ message: 'Validation Failed' }, 422) };
      const numbers = Object.keys(state.upstreamPulls).filter(key => key.startsWith(`${upstream.full_name}#`))
        .map(key => Number(key.split('#')[1]));
      const number = Math.max(1000, ...numbers) + 1;
      const now = new Date().toISOString();
      const created = {
        id: ++state.nextId, node_id: `PR_fake_${number}`, number, state: 'open',
        html_url: `https://github.com/${upstream.full_name}/pull/${number}`,
        title: body.title, body: body.body ?? '', head: body.head, base: body.base,
        user: who.login, merged_at: null, created_at: now, updated_at: now, reviews: [],
      };
      state.upstreamPulls[`${upstream.full_name}#${number}`] = created;
      record(state, { service: 'github', action: 'create_pull', login: who.login, repo: upstream.full_name, number, head: body.head, base: body.base, title: body.title });
      const { reviews, ...publicPR } = created;
      return { response: json({ ...publicPR, user: userObject(state, who.login) }, 201), next: state };
    }
    if ((m = /^\/pulls\/(\d+)(\/files|\/reviews)?$/.exec(rest))) {
      const number = Number(m[1]);
      const sub = m[2] ?? '';
      if (upstream) {
        const pr = state.upstreamPulls[`${upstream.full_name}#${number}`];
        if (!pr) return { response: notFound() };
        if (sub === '' && method === 'GET') {
          const { reviews, ...publicPR } = pr;
          return { response: json({ ...publicPR, user: userObject(state, pr.user) }) };
        }
        if (sub === '/reviews' && method === 'GET') {
          return { response: paginate(request, pr.reviews.map(review => ({ ...review, user: userObject(state, review.user) }))) };
        }
        return { response: notFound() };
      }
      const pr = state.pulls[`${full}#${number}`] ?? Object.values(state.pulls).find(candidate =>
        candidate.repo.toLowerCase() === full.toLowerCase() && candidate.number === number);
      if (!pr) return { response: notFound() };
      if (sub === '' && method === 'GET') return { response: json(prObject(state, pr, origin)) };
      if (sub === '/files' && method === 'GET') return { response: paginate(request, pr.files) };
      if (sub === '/reviews' && method === 'GET') return { response: paginate(request, pr.reviews) };
      if (sub === '' && method === 'PATCH') {
        const denied = requireUser(); if (denied) return { response: denied };
        const body = await request.json().catch(() => ({}));
        if (body.state === 'closed' || body.state === 'open') pr.state = body.state;
        if (typeof body.title === 'string') pr.title = body.title;
        pr.updated_at = new Date().toISOString();
        record(state, { service: 'github', action: 'update_pull', login: who.login, repo: pr.repo, number, changes: body });
        return { response: json(prObject(state, pr, origin)), next: state };
      }
    }
    if ((m = /^\/issues\/(\d+)\/comments$/.exec(rest))) {
      const number = Number(m[1]);
      const pr = Object.values(state.pulls).find(candidate =>
        candidate.repo.toLowerCase() === full.toLowerCase() && candidate.number === number);
      if (!pr) return { response: notFound() };
      if (method === 'GET') {
        const list = Object.values(state.comments)
          .filter(comment => comment.repo === pr.repo && comment.number === number)
          .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id)
          .map(comment => commentObject(state, comment, origin));
        return { response: paginate(request, list) };
      }
      if (method === 'POST') {
        const denied = requireUser(); if (denied) return { response: denied };
        const body = await request.json().catch(() => ({}));
        if (typeof body.body !== 'string' || !body.body) return { response: json({ message: 'Validation Failed' }, 422) };
        const id = ++state.nextId;
        const now = new Date().toISOString();
        state.comments[id] = { id, repo: pr.repo, number, user: who.login, body: body.body, created_at: now, reactions: [] };
        pr.updated_at = now;
        record(state, { service: 'github', action: 'create_comment', login: who.login, repo: pr.repo, number, comment_id: id, body: body.body });
        return { response: json(commentObject(state, state.comments[id], origin), 201), next: state };
      }
    }
    if ((m = /^\/issues\/comments\/(\d+)\/reactions$/.exec(rest))) {
      const comment = state.comments[m[1]];
      if (!comment || comment.repo.toLowerCase() !== full.toLowerCase()) return { response: notFound() };
      if (method === 'GET') {
        return { response: paginate(request, comment.reactions.map((reaction, index) => ({
          id: comment.id * 10 + index, content: reaction.content, user: userObject(state, reaction.user),
        }))) };
      }
      if (method === 'POST') {
        const denied = requireUser(); if (denied) return { response: denied };
        const body = await request.json().catch(() => ({}));
        if (!REACTIONS.has(body.content)) return { response: json({ message: 'Validation Failed' }, 422) };
        const existing = comment.reactions.find(reaction => reaction.user === who.login && reaction.content === body.content);
        if (existing) return { response: json({ content: existing.content, user: userObject(state, who.login) }, 200) };
        comment.reactions.push({ user: who.login, content: body.content });
        record(state, { service: 'github', action: 'create_reaction', login: who.login, repo: comment.repo, comment_id: comment.id, content: body.content });
        return { response: json({ content: body.content, user: userObject(state, who.login) }, 201), next: state };
      }
    }
    if (rest === '/issues' && method === 'POST' && repo === undefined && full.toLowerCase() === `${state.org}/owasp-oasis-app`) {
      const denied = requireUser(); if (denied) return { response: denied };
      const body = await request.json().catch(() => ({}));
      if (typeof body.title !== 'string' || !body.title) return { response: json({ message: 'Validation Failed' }, 422) };
      const number = state.issues.length + 1;
      const issue = { number, title: body.title, body: body.body ?? '', labels: body.labels ?? [], user: who.login };
      state.issues.push(issue);
      record(state, { service: 'github', action: 'create_issue', login: who.login, repo: full, number, title: body.title, labels: issue.labels });
      return { response: json({ ...issue, html_url: `https://github.com/${full}/issues/${number}`, user: userObject(state, who.login) }, 201), next: state };
    }
    return null;
  }

  return {
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === '/__health') return json({ ok: true, service: 'oasis-fake-github' });

      const state = await loadState();
      let result;
      if (url.pathname.startsWith('/__control/')) {
        result = await handleControl(request, url, state);
      } else {
        const injected = matchFailure(state, request, url);
        if (injected) {
          await store.save(state);
          return injected;
        }
        result = url.pathname.startsWith('/hubspot/')
          ? await handleHubSpot(request, url, state)
          : url.pathname.startsWith('/login/oauth/')
            ? await handleOAuth(request, url, state)
            : await handleGitHub(request, url, state);
      }
      if (!result) {
        const entry = { method: request.method, path: `${url.pathname}${url.search}` };
        state.unhandled.push(entry);
        await store.save(state);
        log({ event: 'fake_github_unhandled_route', ...entry });
        return json({ message: 'Not implemented by the OASIS fake GitHub service', ...entry }, 404);
      }
      if (result.next) await store.save(result.next);
      return result.response;
    },
  };
}
