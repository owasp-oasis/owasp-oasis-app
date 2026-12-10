# OWASP OASIS — Site

Two live environments:
- **Production**: https://www.owasp-oasis.org / https://www.owasp-oasis.com
- **Preview (staging)**: https://preview.owasp-oasis.org

**Stack**: React 19 SPA + Cloudflare Worker (TypeScript) + Cloudflare D1 (SQLite) + Cloudflare KV

---

## Contributing

Start with [`CONTRIBUTING.md`](CONTRIBUTING.md) for issue selection, branch and
promotion workflow, implementation expectations, testing, commit messages, pull
requests, and guidance for AI-assisted contributions. Suspected vulnerabilities
in OASIS itself must follow [`SECURITY.md`](SECURITY.md) and must not be
disclosed in a public issue.

All community participation is governed by the
[OWASP Code of Conduct](https://owasp.org/www-policy/operational/code-of-conduct).

---

## Branch strategy

```
main      ← production  — auto-deploys to www.owasp-oasis.org on push
preview   ← staging     — auto-deploys to preview.owasp-oasis.org on push
```

Deployment is handled by **Cloudflare Git integration**. GitHub Actions validates pushes and pull requests but has no Cloudflare credentials and never deploys.

### Required development workflow

All new work starts from the latest `main` on a short-lived, purpose-named branch. Use `feat/new-feature-name` for a feature; use the equivalent `fix/`, `chore/`, or `docs/` prefix when that more accurately describes the change.

```bash
git switch main
git pull --ff-only
git switch -c feat/new-feature-name
```

Keep commits atomic and independently reversible. Commit messages must explain the reason for the change, resulting behavior, verification performed, and rollback scope. Before requesting review, run the complete local check unless the PR documents why a check cannot run:

```bash
npm run check
```

Choose one promotion path based on the validation the change requires:

#### Local validation is sufficient

```text
main → feat/new-feature-name → pull request → main
```

1. Develop and test on `feat/new-feature-name`.
2. Push the feature branch and open a PR from `feat/new-feature-name` into `main`.
3. Merge only after local checks, required GitHub checks, and review pass.
4. The merge to `main` triggers the production deployment through Cloudflare Git integration.

#### Remote preview validation is required

```text
main → feat/new-feature-name → pull request → preview → pull request → main
```

1. Develop and test locally on `feat/new-feature-name`.
2. Open a PR from `feat/new-feature-name` into `preview`.
3. Merge after review; Cloudflare deploys the resulting `preview` branch to `preview.owasp-oasis.org`.
4. Complete remote testing against the preview deployment. Apply fixes on the feature branch and merge them through follow-up `feat/new-feature-name` → `preview` PRs; ensure the final preview build passes.
5. Open a PR from `preview` into `main`, documenting the remote evidence and rollback plan.
6. Merge the `preview` → `main` PR only after remote validation and required checks pass.
7. Reconcile `preview` back to the resulting `main` tip after promotion so both long-lived branches start the next feature from the same commit.

Do not develop directly on `preview`, push directly to either long-lived branch, or mix unrelated features into a preview promotion. If `main` changes while preview validation is underway, bring the updated `main` into the feature/preview candidate through a reviewed PR and repeat the affected remote checks before promotion.

---

## Local development

Authorization and role-protected feature development are documented in
[`AUTHORIZATION.md`](AUTHORIZATION.md). New interactive administrative APIs
must use the GitHub session, server-resolved role, mutation CSRF validation,
and privileged-action audit pattern described there; `ADMIN_SECRET` is not a
browser authorization mechanism.

### First-time setup

```bash
npm ci
wrangler login

# Create a local secrets file, then fill it in (see below)
cp .dev.vars.example .dev.vars

# Create and seed the local D1 database
npm run db:seed
```

The `.dev.vars` file holds local secrets and is git-ignored. Every value is one
you create yourself, and [`.dev.vars.example`](.dev.vars.example) explains each
one. Do not copy preview or production secrets into it. The required values are:

| Variable | Where it comes from |
|---|---|
| `ENVIRONMENT` | `development` |
| `OAUTH_CALLBACK_URL` | `http://localhost:8787/api/auth/callback`. Without it, local sign-in redirects to the preview site. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Your own GitHub OAuth App at https://github.com/settings/developers, with the callback URL above |
| `GITHUB_TOKEN` | Your own fine-grained GitHub token with public-repository read-only access |
| `TOKEN_ENCRYPTION_KEY`, `ADMIN_SECRET` | Random values: `openssl rand -hex 32` |

The HubSpot, Cloudflare analytics and welcome-email variables are optional and
production-oriented; leave them unset unless you are working on that
integration.

### Run the dev server

```bash
npm run dev
```

Opens `http://localhost:8787`. The worker and React SPA both run locally via Miniflare (Cloudflare's local runtime). The D1 database runs as a local SQLite file — it will not have production data.

### Build commands

| Command | What it does |
|---|---|
| `npm run build:worker` | Compiles `worker/` TypeScript → `dist-worker/` |
| `npm run build:frontend` | Bundles React SPA → `dist/` via Vite |
| `npm run build` | Runs both of the above (full build) |
| `npm run check` | Runs the complete test suite and production build |
| `npm run deploy:preview` | Applies pending D1 migrations, then deploys the preview Worker |
| `npm run deploy` | Applies pending D1 migrations, then deploys the production Worker |

---

## File structure

This is a map, not a complete listing. When you add a Worker module, handler,
page, or top-level folder, add a line here.

```
worker/                        ← Cloudflare Worker (TypeScript source)
  index.ts                     ← Entry point: API router (fetch), cron dispatch (scheduled), Workflow class exports
  types.ts                     ← Env interface (every binding and secret) and shared types
  security.ts                  ← Security headers, CORS, CSRF, rate limiting, token encryption, response helpers
  validation.ts                ← Input validators, sanitization, and body parser
  authorization.ts             ← Role ordering and checks (roleAllows); see AUTHORIZATION.md
  db.ts                        ← D1 helpers and the reputation engine (rebuildContributors)
  schemaCompatibility.ts       ← Tolerate missing schema objects while an additive migration rolls out
  github.ts                    ← GitHub API client, OASIS comment/PR body parsers, bot detection
  severity.ts                  ← Finding-severity normalization shared by sync and the PR panel
  reviewBrief.ts               ← Extracts the review brief from a PR body
  # Synchronization
  sync.ts                      ← Shared per-PR processor (comments, reactions, decisions)
  canonicalSync.ts             ← CanonicalSyncWorkflow: the scheduled GitHub → D1 pipeline (production only)
  manualSyncJobWorkflow.ts     ← ManualSyncJobWorkflow: admin-triggered retry of one sync stage
  orphanCleanupWorkflow.ts     ← OrphanCleanupWorkflow: bounded soft-delete of PRs removed from GitHub
  cleanup.ts                   ← Repository inventory reconciliation helpers
  syncJobs.ts                  ← Sync job/run bookkeeping, events, and daily budgets (powers /workspace/sync)
  # Recognition
  responseBadges.ts            ← Response-recognition badges (never affect scores or permissions)
  teamBadges.ts                ← Team badge thresholds and awards
  # Integrations and product features
  analytics.ts                 ← Privacy-safe first-party analytics and Cloudflare analytics collection
  hubspot.ts                   ← Durable, privacy-safe HubSpot contact sync queue
  hubSpotSyncWorkflow.ts       ← HubSpotSyncWorkflow: drains the HubSpot queue in chunks
  scheduledJobs.ts             ← Cron wrapper for the HubSpot dispatch
  welcomeEmail.ts              ← Signup welcome email delivery (mode-gated by WELCOME_EMAIL_MODE)
  welcomeEmailTemplate.ts      ← Welcome email content
  onboarding.ts                ← Current onboarding / "What's new" modal version
  workspacePreferences.ts      ← Workspace preference defaults and validation (shared with the SPA)
  starRepos.ts                 ← Repositories the star prompt offers (shared with the SPA)
  handlers/                    ← One module per API area; routes are wired in index.ts
    auth.ts                    ← /api/auth/* GitHub OAuth login, callback, me, logout; getSession()
    workspace.ts               ← /api/workspace/* meta, repos, PRs, contributors, maintainers, tools
    prPanel.ts                 ← /api/pr-panel/:id/{details,files,comments,react} GitHub proxy
    workflow.ts                ← /api/pr-panel/:id/{workflow,maintainer-decision,submit-upstream}
    vote.ts                    ← POST /api/vote, GET /api/votes/mine
    teams.ts                   ← /api/teams/* community Teams
    preferences.ts             ← /api/preferences/mine (onboarding preferences)
    workspacePreferences.ts    ← /api/preferences/workspace (saved Workspace filters)
    stars.ts                   ← /api/github/stars repository star prompt
    register.ts                ← POST /api/register
    apply.ts                   ← POST /api/apply (retained for API compatibility)
    feedback.ts                ← POST /api/feedback, creates a GitHub issue from the preview banner
    analytics.ts               ← /api/analytics/* collection and /api/admin/analytics*
    adminUsers.ts              ← /api/admin/users and role assignment
    syncStatus.ts              ← /api/sync/status (public, cached)
    syncRetry.ts               ← /api/admin/sync/jobs/:job/retry
    syncCancel.ts              ← /api/admin/sync/runs/:id/cancel

src/                           ← React SPA (frontend)
  main.tsx, App.tsx            ← Bootstrapping and all client routes
  analytics.ts                 ← Client page-view and engagement reporting
  workspacePreferences.ts      ← Client side of saved Workspace preferences
  context/                     ← AuthContext (GitHub session), WorkspaceContext, StarPromptContext
  lib/                         ← Small pure helpers (events calendar, SANS voting banner)
  pages/                       ← Public pages (Home, About, Overview, Support, Sponsors, News, Brand,
                                  Calculator), Admin, AdminAnalytics, SyncStatus, and the Workspace shell
    workspace/                 ← Workspace tabs and helpers: MyQueue, PRsTab (Fixes), ContributorsTab
                                  (Validators), MaintainersTab, ProjectsTab, TeamsTab/TeamWorkspace,
                                  ToolsTab (Fix automation), Preferences, WorkspaceLayout, useWorkspaceData
  components/
    PRPanel/                   ← Slide-out PR panel: Summary, Body, Changes, Comments, Workflow, PR tabs
    ContributorPanel/, ProjectPanel/  ← Slide-out contributor and repository panels
    ContributionRoles/, OnboardingModal/, StarPrompt/
    Nav, Footer, PreviewBanner, AwardBanner, RegisterForm, SortableTable, ColHeader,
    VoteForm, VoteModal, QuotesCarousel, ContributorAvatar, AnalyticsTracker

tests/
  worker/unit/                 ← Pure-function tests in workerd
  worker/integration/          ← Handler and Workflow tests with in-memory D1/KV (helpers.ts, fetchMock.ts)
  frontend/                    ← Tests for frontend helpers
  scripts/                     ← Python check for the Sheets workflow (run in CI)

schema.sql                     ← Full current D1 schema for a fresh database (keep in step with migrations)
migrations/                    ← Ordered D1 migrations; read migrations/README.md before adding one
seeds/                         ← Local-only seed data (dev.sql is used by npm run db:seed)
scripts/                       ← Repo tooling (check-migrations.mjs, preview and deployment helpers)
design-system/                 ← OASIS brand rules, tokens, and UI kit (start with SKILL.md)
docs/, Product/                ← Feature briefs, handoffs, and product specs
wrangler.toml                  ← Worker config: routes, bindings, crons, Workflows (preview + production)
wrangler.test.toml             ← Test-only bindings with fake values
tsconfig.*.json, vite.config.ts, vitest.config.ts
export-db.js                   ← Utility: export D1 registrations to CSV
.dev.vars.example              ← Template for local secrets; copy to .dev.vars (git-ignored)
```

Crons (production): `0 */4 * * *` canonical sync, `15 * * * *` HubSpot
dispatch, `45 3 * * *` Cloudflare analytics collection.

### How the build pipeline works

Running `npm run build` does three things in sequence:

1. **`tsc -b`** — type-checks the frontend and node configs (no output, errors only)
2. **`tsc -p tsconfig.worker.json`** — compiles `worker/*.ts` + `worker/handlers/*.ts` into `dist-worker/*.js`
3. **`vite build`** — bundles the React SPA into `dist/`

Wrangler then deploys `dist-worker/index.js` as the Worker and `dist/` as the static assets.

---

## Worker module overview

The worker handles all server-side logic. Here is what each module is responsible for:

| Module | Responsibility |
|---|---|
| `index.ts` | Route dispatch — maps `GET`/`POST` paths to handlers; handles redirects, CORS, error boundary; exports `fetch` and `scheduled` |
| `security.ts` | Content Security Policy, security response headers, CORS preflight, CSRF token generation and validation, rate limiting (KV-backed), `jsonOk`/`jsonErr` response helpers |
| `validation.ts` | Sanitizes and validates all user input: email (RFC 5322 + blocklist), GitHub username, name, role, request body size and JSON parsing |
| `db.ts` | All D1 read/write operations: upsert repos, PRs, participants, contributors; sync state key/value store; `rebuildContributors` aggregation |
| `responseBadges.ts` | Calculates Validation Contributor, First Responder, Fast Responder, and Coverage Contributor independently of reputation and vote weight; recorded historical validations count toward the first two |
| `github.ts` | GitHub REST API client (`ghFetch`, `ghFetchAll` with pagination); parses OASIS decision comments (`accept`/`modify`/`reject`); detects SAST tool from PR body; filters automated/bot accounts |
| `sync.ts` | `runSync` — full sync for cron (1000 subrequest limit, fetches reactions); `runSyncOneRepo` — cursor-based chunked sync for manual trigger (10 PRs per call, 50 subrequest limit); shared `processPR` function used by both |
| `hubspot.ts` | Queues registration and application contact data in D1, then syncs it to HubSpot with retries and privacy-safe logging |
| `handlers/workspace.ts` | Six read-only API endpoints: `/api/workspace/meta`, `/repos`, `/prs`, `/contributors`, `/maintainers`, `/tools` |
| `handlers/register.ts` | `POST /api/register` — validates and atomically queues registration contact data for HubSpot |
| `handlers/apply.ts` | `POST /api/apply` — stores role applications and queues contact fields for HubSpot while keeping narrative text in D1 |
| `handlers/feedback.ts` | `POST /api/feedback` — creates a GitHub issue in this repo via the API |
| `handlers/auth.ts` | GitHub OAuth flow: `GET /api/auth/login`, `GET /api/auth/callback`, `GET /api/auth/me`, `POST /api/auth/logout` — session management via D1 `user_sessions` table |
| `handlers/vote.ts` | `POST /api/vote` — submit an OASIS validation vote (accept/modify/reject) as a GitHub comment; `GET /api/votes/mine` — return all votes cast by the current user |
| `handlers/prPanel.ts` | PR Panel proxy: `GET /api/pr-panel/:id/details`, `/files`, `/comments`; `POST /api/pr-panel/:id/react` — proxies GitHub API using the server-side token; reactions use the user's own OAuth token |

---

## Frontend pages

| Page | Route | Description |
|---|---|---|
| Home | `/` | Landing page with hero, feature overview, registration form, and quotes carousel |
| Workspace | `/workspace/pull-requests` | Task-focused work area with directly linkable Pull Requests, Projects, Contributors, and Maintainers tables; `/workspace` redirects here |
| About | `/about` | Team, project background, and OWASP affiliation |
| Overview | `/overview` | How OASIS works — full process walkthrough |
| Support | `/support` | How to help: share social messages, targeted conversations, become a validator, sponsor the project |
| Sponsors | `/sponsors` | Current sponsors and sponsor interest form |

---

## Frontend components

| Component | Description |
|---|---|
| `Nav` | Top navigation bar with links to all pages; shows logged-in GitHub avatar and logout when authenticated |
| `Footer` | Site-wide footer |
| `PreviewBanner` | Dismissible banner shown on the preview environment indicating the site is in staging; includes a link to submit feedback |
| `RegisterForm` | Validator/sponsor registration form — posts to `POST /api/register` |
| `SortableTable` / `ColHeader` | Generic sortable data table used by all workspace tabs. Accepts an optional `toolbarRight?: ReactNode` rendered flush-right in the search toolbar (used by `PRsTab` for filter pills). `emptyMessage` accepts `ReactNode` so empty states can include interactive elements. |
| `QuotesCarousel` | Auto-advancing animated carousel for testimonial/quote content on the Home page |
| `PRPanel` | Slide-out side panel shown when a PR row is clicked in the workspace; contains five tabs: **Summary** (CWE, CVE, CVSS, TL;DR, consensus), **Body** (full PR description rendered as markdown with Mermaid support), **Diffs** (per-file sub-tab bar with side-by-side or unified diff and intra-line character highlighting; diff view dropdown is internal to this tab), **Comments** (GitHub issue comments with reactions and OASIS decision badges), and **PR** (link to open on GitHub) |
| `VoteForm` | Form inside the PR Panel for submitting an accept/modify/reject vote; builds the OASIS validation comment template and posts to `POST /api/vote` |
| `VoteModal` | Modal wrapper that prompts unauthenticated users to sign in with GitHub before voting |

---

## Authentication

GitHub OAuth is used for features that write to GitHub (voting, reactions). No account is required to browse the site or Workspace.

### Flow

```
User clicks "Sign in with GitHub"
  → GET /api/auth/login
      sets __oauth_state cookie
      redirects to github.com/login/oauth/authorize
  → GitHub redirects to GET /api/auth/callback?code=...&state=...
      validates state (timing-safe)
      exchanges code for access token
      fetches GitHub user info (login, avatar_url)
      creates session row in D1 user_sessions (30-day TTL)
      sets HttpOnly session cookie
      redirects to /workspace/pull-requests
  → GET /api/auth/me  (called on every page load)
      returns { user: { login, avatar_url } } or { user: null }
  → POST /api/auth/logout  (requires CSRF token)
      deletes D1 session row
      clears session cookie
```

### Required secrets for auth

| Secret | Purpose |
|---|---|
| `GITHUB_CLIENT_ID` | GitHub OAuth App client ID |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth App client secret |

The OAuth callback URL registered in the GitHub app must be `https://preview.owasp-oasis.org/api/auth/callback`.

### D1 tables

- **`user_sessions`** — one row per active session; stores `session_id` (64-char hex, used as cookie value), `github_login`, `avatar_url`, `github_token` (user's OAuth token, never sent to browser), `expires_at` (30 days)
- **`user_votes`** — one row per `(github_login, pr_id)` pair; records the user's decision and the resulting GitHub comment ID

---

## Team invitation notifications

Signed-in users with pending Team invitations see one dismissible notification
with the invitation count. **View invitations** opens **Workspace → Teams →
Your teams**, where each invitation can be accepted or declined. Invitations to
inactive Teams and resolved invitations are excluded. OASIS does not currently
expire invitations automatically.

Dismissing the notification leaves invitations pending and hides the reminder
for the current login session, including page reloads and other tabs on the same
origin. The dismissal covers invitations through the highest dismissed invite
ID, so a later invitation shows the reminder again. The browser stores only
this numeric watermark under a non-authenticating session-digest key; invitation
details and session credentials are not stored in local storage. If browser
storage is unavailable, dismissal lasts until the page reloads. Invitation state
refreshes on login, window focus, and responses from Your teams.

The existing authenticated `/api/teams/mine` endpoint supplies invitation state
and a UI-only `notification_session` digest with `Cache-Control: no-store`.
`POST /api/teams/:id/members` accepts `decline_invite` alongside `accept_invite`;
both require the invitee's session, CSRF protection, and a pending invitation to
an active Team. Acceptance resolves the invitation and creates membership in
one database transaction. No schema migration is required.

---

## Voting system

Validators can submit their OASIS validation decision directly from the workspace PR panel.

### How it works

1. User clicks a PR row in the workspace → PR Panel slides open
2. User clicks the "Vote" tab (sign-in modal shown if not authenticated)
3. User selects **Accept**, **Modify**, or **Reject** and fills in the structured form
4. `POST /api/vote` validates CSRF, session, rate limit, and body; then:
   - Posts a formatted OASIS comment to GitHub using the user's OAuth token (comment appears as them)
   - Upserts `pr_participants` for the PR
   - Increments `consensus_accept/modify/reject` and `participants` on `pull_requests`
   - Upserts the `contributors` row for the user
   - Inserts a `user_votes` record
5. The PR table shows a **My Vote** column reflecting the decision, with row highlight (green = agree with majority, red = disagree)

### Vote constraints

- One vote per user per PR (enforced in both D1 and the UI)
- Voting only permitted on open PRs
- Reject votes require a `summary` (reason); Accept/Modify require `confidence` (Low/Medium/High) and a `summary`
- Accept, Modify, and Reject may include optional answers about vulnerability validity, security regressions, remediation, and functional regressions. Hardening is one vulnerability-classification answer, never a final vote. Reject's required Summary and optional Blocking issues / To reconsider fields explain why the proposal should not proceed. Duplicate keeps its parent-PR workflow and has no assessment questions.
- All text fields capped at 2000 characters

### Comment format

Accept/Modify votes post:
```
Validation summary:

|  |  |
| :-- | :-- |
| Decision | Accept |
| Confidence | High |

Security assessment:

| Question | Answer |
| :-- | :-- |
| Vulnerability assessment | Yes |

### Summary

...

### Next step

...
```

When supplied, Accept, Modify, and Reject comments also include a **Security
assessment** table with only the questions the reviewer answered, placed
directly after the decision table and before the first `###` section.
Unanswered questions remain absent from the comment and NULL in D1; they are
not converted to an unknown answer. The sync only reads an assessment table
that appears before the first `###` heading, so text inside the free-text
sections can never be read back as assessment answers.

Reject votes post:
```
Rejection summary:

|  |  |
| :-- | :-- |
| Decision | Reject |

### Reason

...

### Blocking issues

...

### To reconsider

...
```

Duplicate votes keep Decision and Parent PR in the table, followed by a Notes
section. Free-text sections preserve paragraphs and Markdown code blocks;
empty optional sections display an em dash. Only structured metadata goes in
table cells, so multiline feedback cannot break the generated table.

---

## Workspace pull-request table

The **Pull Requests** table in the Workspace is the primary work queue for validators and is directly linkable at `/workspace/pull-requests`.

### Columns

| Column | Notes |
|---|---|
| Pull Request | Combined column: muted repo-name link (top) + PR number and full title below. Title truncated by CSS ellipsis — no JS slice. |
| Community status | OASIS validator outcome badge (`Needs Review`, `Trusted`, `Rejected`, `Accepted`). The header is an interactive `ⓘ` popover listing all status definitions and the Trusted criteria thresholds. |
| Workflow | Separate maintainer/upstream lifecycle badge (`Maintainer Review`, `Changes Requested`, `Maintainer Accepted`, `Submitted Upstream`, `Upstream Changes Requested`, `Merged Upstream`, or `Closed Without Merge`). |
| My Vote | Shown only when logged in. Displays the user's vote with coloured badge. Row gets a coloured left-border inset shadow: green = Accept, amber = Modify, red = Reject. Also shows `pr-row-agree` (green tint) or `pr-row-disagree` (amber tint) bg overlay when the user's vote matches/diverges from the crowd plurality. |
| Consensus | Compact stacked bar (Accept/Modify/Reject proportions) + total vote count. Tooltip shows breakdown including OASIS vs non-OASIS comment counts. |
| Participants | Total unique participants. |
| Last updated | Formatted date. |
| ›  | Hover-only chevron signalling the row is clickable. |

### Filter pills

"Quick filters:" pills sit below the search input in the shared toolbar. When logged in, a **Needs My Vote** pill appears showing the count of unreviewed open PRs. Selecting it when there are none shows: _"You've reviewed all open PRs — great work!"_ with a "View all PRs" inline button.

The **Project** dropdown filters the queue to a repository. Its selection is stored in the `repo` query parameter, so the filtered Workspace URL can be copied and shared directly.

### Status thresholds (stub)

`Trusted` requires ≥10 participants and ≥75% Accept votes among open PRs. These thresholds are explicitly marked as stubs in the UI and TODO list — they will be ratified by the OASIS community.

---

## PR Panel

The PR Panel is a slide-out side panel that loads live GitHub data for any PR in the Workspace.

### API endpoints

| Endpoint | Method | Description |
|---|---|---|
| `/api/pr-panel/:id/details` | GET | PR metadata: title, state, author, CWE/CVE/CVSS parsed from title and body, TL;DR, detection tool, additions/deletions |
| `/api/pr-panel/:id/files` | GET | Changed files list with unified patch hunks |
| `/api/pr-panel/:id/comments` | GET | All GitHub issue comments with reactions and OASIS decision parsing |
| `/api/pr-panel/:id/react` | POST | Add a GitHub reaction to a comment using the user's OAuth token (requires auth) |
| `/api/github/stars` | GET | Whether the signed-in user has starred `OWASP/oasis` and `owasp-oasis/project-overview` (requires auth) |
| `/api/github/stars` | POST | Star those two repositories with the user's OAuth token; only called from an explicit button click (requires auth + CSRF; shares the per-IP action rate limit) |

All endpoints look up `repo_name` and PR `number` from D1 by the internal `id`, then proxy the relevant GitHub REST API endpoint using the server-side `GITHUB_TOKEN`. The `react` endpoint uses the user's session token so reactions appear as the authenticated user.

### Frontend tabs

| Tab | Content |
|---|---|
| Summary | CWE ID and description, CVE/CAPEC/CVSS, severity, TL;DR, detection tool, consensus vote counts, participant count |
| Body | Full PR description rendered as GitHub-flavoured markdown, including Mermaid diagrams and `<details>`/`<summary>` HTML |
| Diffs | Per-file sub-tab bar (last 2 path segments as tab label, full path in tooltip, `+add −del` churn inline). Diff view dropdown (Split / Split+char / Unified / Unified+char) lives inside this tab. Column widths set via `<colgroup>` for correct sizing. |
| Comments | GitHub issue comments with author avatar, OASIS decision badge (Accept/Modify/Reject), emoji reactions |
| PR | Direct link to open the PR on GitHub |

---

## Feedback

`POST /api/feedback` creates a GitHub issue in the `owasp-oasis/owasp-oasis-app` repository tagged `preview-feedback`. The form is accessible from the PreviewBanner.

### Request body

| Field | Type | Required | Notes |
|---|---|---|---|
| `description` | string | Yes | 10–5000 characters |
| `severity` | string | No | `bug`, `suggestion`, or `other` (default) |
| `contact` | string | No | Max 200 characters; included in the issue body |

---

## Admin endpoint

`GET /api/admin/registrations` returns all registration rows (id, name, email, github, role, created_at). Protected by the `ADMIN_SECRET` environment variable — pass it in the `X-Admin-Secret` header.

```bash
curl https://preview.owasp-oasis.org/api/admin/registrations \
  -H "X-Admin-Secret: <your-secret>"
```

---

## Database

The D1 database (`oasis-db`) is shared between the preview and production workers. All commands that operate on the remote DB need `--remote`.

```bash
# Query registrations
wrangler d1 execute oasis-db --remote \
  --command="SELECT * FROM registrations ORDER BY created_at DESC"

# Count registrations
wrangler d1 execute oasis-db --remote \
  --command="SELECT COUNT(*) as total FROM registrations"

# Apply schema to a fresh database
wrangler d1 execute oasis-db --remote --file=schema.sql

# Check workspace sync state
wrangler d1 execute oasis-db --remote \
  --command="SELECT * FROM sync_state"
```

If your CLI is logged into a different Cloudflare account, prefix commands with:
```bash
CLOUDFLARE_ACCOUNT_ID=<your-account-id> wrangler d1 execute ...
```

The account ID is in the Cloudflare dashboard under **Account Home → Overview** (right sidebar).

---

## Secrets

Secrets are set per-worker and are not shared between preview and production. HubSpot synchronization is enabled only where `HUBSPOT_TOKEN` is configured. The daily analytics archive is enabled only in production when both Cloudflare analytics secrets are configured.

```bash
# Set secrets on the preview worker
wrangler secret put GITHUB_TOKEN        --name owasp-oasis-app-preview
wrangler secret put ADMIN_SECRET        --name owasp-oasis-app-preview
wrangler secret put GITHUB_CLIENT_ID    --name owasp-oasis-app-preview
wrangler secret put GITHUB_CLIENT_SECRET --name owasp-oasis-app-preview
wrangler secret put HUBSPOT_TOKEN         --name owasp-oasis-app-preview

# List secrets on the preview worker
wrangler secret list --name owasp-oasis-app-preview
```

### Required secrets

| Secret | Purpose |
|---|---|
| `GITHUB_TOKEN` | Service account PAT — used by sync engine and PR panel proxy. Needs `public_repo` scope. Must belong to a member of the `owasp-oasis` GitHub org. |
| `ADMIN_SECRET` | Shared secret for `GET /api/admin/registrations`. Send via `X-Admin-Secret` header. |
| `GITHUB_CLIENT_ID` | GitHub OAuth App client ID — used for validator sign-in. |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth App client secret — used to exchange OAuth codes for access tokens. |
| `HUBSPOT_TOKEN` | HubSpot private-app token. Requires only `crm.objects.contacts.read` and `crm.objects.contacts.write`. |
| `CLOUDFLARE_ANALYTICS_TOKEN` | Cloudflare API token used only by the production daily archive. Scope it to the OASIS zone with Analytics Read permission. |

The non-secret `CLOUDFLARE_ZONE_ID` is committed under `[env.production.vars]` in `wrangler.toml` so Git-based deployments preserve it. Set only the production Analytics API token interactively:

```bash
npx wrangler secret put CLOUDFLARE_ANALYTICS_TOKEN --env production
```

The adaptive collector runs daily at 03:45 UTC, archives at most five closed days per run, and seeds a seven-day queue that fits that dataset's short retention. A separate admin-triggered historical job first discovers the zone's `httpRequests1dGroups` capability and retention, then archives at most five eligible older days per run. It never guesses a retention window, and each date records its source dataset and available metric families. Once archived in D1, daily aggregates remain available for the application's longer retention period. Administrators can inspect or retry both jobs from `/workspace/status` and inspect their aggregates at `/admin/analytics`. Preview collection is disabled because preview shares the production D1 database.

`HUBSPOT_PROPERTY_MAP` is a non-secret JSON environment variable that maps OASIS fields to existing HubSpot custom-property internal names. Supported keys are `github`, `role`, `source`, `organization`, and `submitted_at`; omitted fields are not sent. For example: `{"github":"oasis_github","role":"oasis_role","source":"oasis_source"}`.

The `GITHUB_TOKEN` must have `public_repo` scope and belong to a member of the `owasp-oasis` GitHub org.

---

## Manual deploy

Cloudflare auto-deploys on push, but if you need to deploy manually, build first and then run the environment-specific deploy command:

```bash
# Set your Cloudflare account ID
export CLOUDFLARE_ACCOUNT_ID=<your-account-id>

# Build and deploy the preview worker
npm run build && npm run deploy:preview

# Build and deploy the production environment to owasp-oasis
npm run build && npm run deploy
```

---

## Commit convention

```
feat: add workspace tools tab
fix: CSRF cookie not sent on mobile Safari
chore: update wrangler to 4.x
docs: update README for TypeScript refactor
refactor: extract PR processing into shared function
style: fix table alignment on mobile
```

## Public Status Dashboard

`/dashboard` displays database-backed community totals and is linked from the
main navigation and footer. `GET /api/dashboard?range=30|90|all` supplies a
single aggregate snapshot; it never substitutes demonstration data. Failed
reads return 503, and the page offers a retry. `/api/count` likewise returns
503 on database failure instead of a successful zero.

Metric definitions:

- **Community registrations:** all rows in `registrations`, including form
  registrations and automatic GitHub sign-in registrations. This is a count
  of registration records, not a deduplicated count of people.
- **Reviewers who voted · 90 days:** distinct reviewers in `user_votes` during
  the current UTC day and preceding 89 days, across all retained votes.
- **Recorded votes / Community votes:** the canonical `user_votes` projection,
  one retained vote per reviewer/fix, including GitHub imports. Ordinary
  discussion and automated validator comments are excluded by the existing
  vote-import pipeline. These totals are not raw comment counts or an audit
  history of superseded decisions. The total is all-time and independent of
  whether the associated project or fix is currently active.
- **Forked projects:** all active repositories tracked in `repos`, including
  forks that have no candidate fixes yet. **Candidate fixes / current status:**
  aggregates over all current non-deleted fixes in active projects, with no
  500-row limit. Status precedence matches Workspace: closed
  and marked merged upstream; other closed; open and meeting the 10-participant,
  75%-Accept threshold; otherwise needs review.
- **Candidate trend:** cumulative creation counts within 30/90 UTC calendar
  days or all available history, sampled at twelve date boundaries through
  today. Only fixes with valid creation dates appear in the chart.
- **Review activity:** retained votes grouped by their own `voted_at` date over
  84 UTC calendar days through today, including today's partial day. This
  does not assign historical votes to a PR's last-update date.

The response includes a query timestamp and the existing GitHub sync timestamp.
A missing sync timestamp or one older than eight hours is flagged in the UI.
Responses may be publicly cached for 60 seconds; Refresh requests a new snapshot.
No person identifiers are returned or displayed by the dashboard. Every active
project is included in the comparison; the recent-fix list is limited to ten
items. No database migration, credential, or new binding is required.

Run `npx vitest run tests/worker/integration/dashboard.test.ts` for dashboard
regressions, then `npm run check` for the full test/build gate.
