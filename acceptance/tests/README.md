# Acceptance specs

Playwright specs that exercise a running OASIS environment through its HTTP API
and in a browser. They never touch production: each run uses a throwaway
environment from [`acceptance/env`](../env/README.md), whose GitHub and HubSpot
are the [fake service](../fake-github/README.md).

## Running

```bash
npm run build && npm run test:acceptance          # starts and stops a local environment itself
```

```bash
npm run test:acceptance:smoke                     # only @smoke specs
```

```bash
ACC_STATE=.wrangler/acceptance/<id>/state.json npm run test:acceptance   # reuse an acc:up environment (local or cloud)
```

Reports go to `playwright-report/`, and traces and screenshots of failures go to
`test-results/acceptance/`. The local tier writes the Worker's console output to
`.wrangler/acceptance/<id>/worker.log`; set `ACC_KEEP_STATE=1` to keep that
folder after the run.

## Layout

| Folder | What goes there |
| --- | --- |
| `api/` | Behaviour through the HTTP API: auth, forms, voting, teams, account, security boundaries. |
| `jobs/` | Background work: Workflows and queues, triggered through the `X-Admin-Secret` operator endpoints. |
| `ui/` | Browser journeys and page rendering. |
| `regressions/` | `bug-<issue>.spec.ts`, one per fixed bug ([guide](regressions/README.md)). |
| `support/` | Fixtures and environment clients. |

Tag a test `@smoke` (in its title or its `describe`) when it proves a core
journey works. The cloud tier must pass at least the smoke set.

## Writing a spec

Import `test` and `expect` from `../support/fixtures`, not from
`@playwright/test`. The fixtures are:

- `as('member' | 'newcomer' | 'moderator' | 'admin' | 'owner')`: an API client
  signed in as that persona. It has a fake-GitHub token and a valid CSRF pair, so
  mutations work as they do in the browser.
- `anon`: an API client with CSRF and no session. The plain `request` fixture
  has neither.
- `signIn(persona, context?)`: puts a persona's session cookies into a browser
  context. To exercise the real login button, set the `fake_github_login`
  cookie on `env.github_url` instead (see `ui/sign-in.spec.ts`).
- `github`: the fake GitHub's control API.
  - `mark()` + `writes(since)`: assert what the app wrote to GitHub or HubSpot.
  - `scenario(...)`: change GitHub before triggering sync, for example `add_pr`,
    `update_pr`, `merge_upstream` or `add_comment`.
  - `fail({ route, status, count })`: inject outages. Always pass `count` so
    the failure does not leak into later tests.
- `control`: the app's `/api/__acceptance/*` routes (health, personas, captured
  emails).
- `eventually(fn)`: polls for asynchronous results such as Workflows and queues.
- `unique(prefix)`: a unique suffix for anything a test creates.

The tests share one environment and run one at a time. Do not reset the
database. Create uniquely named data and assert on it, and find existing data
(for example an open PR) through the API instead of hard-coding ids.

Every test is guarded automatically. It fails if the Worker tried to reach any
host other than the fake (local tier), or called a GitHub route the fake does
not implement. If you hit the second case, add the route to
`acceptance/fake-github/app.mjs`, with a test there.
