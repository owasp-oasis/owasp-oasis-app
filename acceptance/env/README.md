# Acceptance environment lifecycle

Creates, destroys and rebuilds a throwaway OASIS environment for acceptance
tests. It never touches the production D1 database, KV namespace or Workers
that `www` and `preview` share. Each environment exists only while tests run.

| Tier | What runs | Used for |
| --- | --- | --- |
| `local` (default) | The built Worker (`dist-worker` + `dist`) in Miniflare, with in-memory D1 and KV, all four Workflows, and the [fake GitHub service](../fake-github/README.md) on localhost. | Every pull request; local development. |
| `cloud` | Real Cloudflare resources named `oasis-acc-<id>*`: app Worker, fake GitHub Worker, D1, KV and Workflows on `workers.dev`. | `preview → main`, nightly, manual runs. |

## Commands

```bash
npm run acc:up                                   # local tier, in the background
```

```bash
npm run acc:up -- --foreground                   # local tier in this terminal; Ctrl+C stops it
```

```bash
npm run acc:up -- --tier=cloud --label=pr170     # needs the acceptance Cloudflare token
```

```bash
npm run acc:down                                 # stop/destroy the current environment (or --id=<id>)
```

```bash
npm run acc:rebuild                              # down, then up
```

```bash
npm run acc:janitor -- --dry-run                 # list cloud resources older than 6 hours
```

```bash
npm run acc:status
```

`acc:up` runs `npm run build` first (skip with `--no-build`). Other options:
`--port`, `--github-port`, `--no-seed`, `--timeout-seconds`, `--max-age-hours`.

When it is ready, `acc:up` prints one JSON line with the path of the state file,
`.wrangler/acceptance/<id>/state.json` (mode 0600, git-ignored). The suite reads
it for:

- `base_url`, `github_url`
- `control_token` for `/api/__acceptance/*` (header `x-acceptance-control-token`)
- `github_control_token` for the fake's `/__control/*` (header `x-control-token`)
- `admin_secret` for `X-Admin-Secret` operator endpoints
- `outbound_blocked_log` (local tier): every outbound request the Worker tried to
  make to anything other than the fake GitHub service. It must stay empty.

All tokens and secrets are generated per run. None is copied from production.

## What the environment contains

- **Vars:** `ENVIRONMENT=acceptance`, GitHub and HubSpot base URLs pointing at
  the fake, `WELCOME_EMAIL_MODE=capture` (emails go to `email_outbox_capture`),
  and `RATE_LIMIT_MAX=1000`. No `send_email` binding, no cron triggers, no
  routes, no zone id.
- **Database:** `schema.sql` followed by every migration, statement by
  statement. Statements that fail only because `schema.sql` already has the
  column (`duplicate column name`) are skipped, and anything else stops the
  build. This is needed because `schema.sql` alone lacks some migrated tables
  (for example `sync_job_runs`), while the migrations alone assume the original
  base tables. Every migration is then recorded in `d1_migrations`.
- **Seed:** roles for the acceptance personas, plus the fake dataset's
  repositories and PRs, as if a sync had already run. Use `--no-seed` for an
  empty database. Tests that exercise sync add data on the fake and trigger
  `POST /api/admin/sync/canonical/run`; the Workflow runs in both tiers.

## Cloud tier

Needs two environment variables:

- `CLOUDFLARE_API_TOKEN`: a dedicated acceptance token, kept only in the GitHub
  `acceptance` environment.
- `CLOUDFLARE_ACCOUNT_ID`

The CLI never falls back to a logged-in Wrangler session.

`up` runs these steps:

1. Create D1 and KV.
2. Generate `wrangler.json` and `github.wrangler.json`.
3. Deploy the fake GitHub Worker.
4. Load the bootstrap SQL into the new D1 (`wrangler d1 execute --remote` with
   the generated config).
5. Deploy the app with `--secrets-file`.
6. Wait for both health checks.

`down` finds the environment's resources by name and deletes them in this
order: Workers, Workflows, D1, KV. The janitor deletes any `oasis-acc-*`
resource older than `--max-age-hours`. Its age comes from the creation time
encoded in the name.

**Safety rails** ([`safety.mjs`](safety.mjs)) run before any remote call and
stop the run on the first problem:

- Every name must start with `oasis-acc-`.
- The Worker, D1, KV and Workflow names and ids must not match anything in
  `wrangler.toml` (preview or production).
- The generated config must have `workers_dev` set, and no routes, `[env]`
  sections, crons, `send_email` or other bindings.
- `ENVIRONMENT` must be `acceptance`, and email must be in capture mode.
- External URLs must not point at GitHub, HubSpot or owasp-oasis hosts.
- Wrangler is never run with `--env`, and only with a generated config.
- Deleting a resource re-checks its name and id against production.

Cloudflare's Workers Free plan limits the number of D1 databases per account,
so run cloud environments one at a time (a CI `concurrency` group).

## CI

[`.github/workflows/acceptance.yml`](../../.github/workflows/acceptance.yml) has
four jobs:

| Job | Runs on | What it does |
|---|---|---|
| Acceptance (local) | every PR into `preview` or `main`; manual | Builds, then runs the whole suite against the local tier. Meant to be a required check. |
| Acceptance (cloud) | PRs from this repo's `preview` into `main`; nightly; manual | `acc:up --tier=cloud --label=gh<run>-<attempt>`, the whole suite with `ACC_STATE`, `wrangler tail` to an artifact, then `acc:down` under `if: always()`. Concurrency group `acceptance-cloud`, never cancelled mid-run. |
| Acceptance janitor | nightly; manual | `acc:janitor --max-age-hours=6`. |
| Report nightly failure | nightly, when cloud or janitor failed | Opens an issue, or comments on the open one. |

The cloud and janitor jobs use the GitHub environment `acceptance`, which must
hold `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Fork PRs never reach
it. [`ci-outputs.mjs`](ci-outputs.mjs) turns `acc:up` output into step outputs
(state path and Worker name only, never the secrets in the state file).

Artifacts hold the Playwright report, traces and worker logs. `state.json` and
the generated `*.secrets.json` files are never uploaded.

## Tests

```bash
npm run test:acceptance-env
```

- `env.test.mjs` covers names, safety rails, the database bootstrap, and
  up/down/janitor against a fake Cloudflare API. It makes no network calls.
- `local.test.mjs` starts the local tier and checks the following:
  - The SPA loads with the seeded data.
  - The control-route token is enforced.
  - OAuth login works through the fake.
  - The canonical sync Workflow pulls in a new PR.
  - Nothing left the sandbox.

  It needs `npm run build` first, so `npm run check` runs it after the build.
