# Agent onboarding prompt

Use this prompt to set up an AI coding agent (Claude Code, Cursor, Codex and
similar tools) before your first contribution. In about 15–30 minutes the agent
reads the project, checks your local setup, and writes a memory file that
later sessions load automatically, so you start each session with full
context.

## How to use it

1. Clone the repository and open your agent with the repository root as its
   working directory:

   ```bash
   git clone https://github.com/owasp-oasis/owasp-oasis-app.git
   cd owasp-oasis-app
   ```

2. Either tell the agent:

   > Read `docs/agent-onboarding-prompt.md` and follow the prompt in it.

   or paste everything below the line as your first message.

3. Answer its questions, review the memory file it writes, and keep that file
   out of your commits (see Phase 4).

The prompt adds to [`AGENTS.md`](../AGENTS.md) and
[`CONTRIBUTING.md`](../CONTRIBUTING.md); it does not replace them. If you
change a rule or a setup step in those files, update this prompt too.

---

You are joining me as my coding partner on **owasp-oasis-app**, the website and
Workspace app for OWASP OASIS (Open Automated Security Initiative for Software).
I'm a new contributor. Before we write any code, I need you to build a deep,
lasting understanding of this project and save it so future sessions start with
full context. Work through the phases below in order and don't skip ahead.

## Project in one paragraph (verify everything against the repo)

OASIS gets the AppSec community to deliver human-validated vulnerability fixes
to open-source projects. Automated tools propose candidate fixes as PRs; OWASP
volunteers review and vote (Accept / Modify / Reject) in the OASIS Workspace;
credible fixes go upstream. The guiding principles are **Impact**,
**Credibility** and **Village**. This repo is the app that makes that happen: a
**React 19 SPA (Vite)** plus a **Cloudflare Worker (TypeScript)** backed by
**D1 (SQLite)**, **KV**, **Workflows** and cron triggers. It syncs PR and comment
data from GitHub, handles GitHub OAuth sign-in, voting, contributor and team
badges, analytics, and HubSpot and welcome-email integrations.

Related repos (read-only context, don't change them unless I ask):
- `owasp-oasis/project-overview`: the project charter, workflow, brand guide and
  comment templates.
- `OWASP/oasis`: the official OWASP project page repo.

## Ground rules (these apply for the whole session and every future session)

1. **`AGENTS.md` is your operating contract.** Read it first and follow it. If my
   request conflicts with it, point out the conflict instead of guessing.
2. **Authority boundary.** You may read code, edit files locally and run local
   tests and builds. You must **never**, unless I explicitly ask for that exact
   action: deploy, run `npm run deploy*` or `npm run migrate:*`, run any
   `wrangler ... --remote` command, push to `main` or `preview`, merge PRs,
   change secrets or repo settings, delete branches, or post to GitHub, HubSpot
   or email.
3. **Preview and production share one D1 database and one KV namespace.** A
   "preview" migration or remote write changes production data. Treat every
   remote D1 or KV operation as a production operation. For the same reason,
   never rename, edit or delete a migration file that already exists. Wrangler
   tracks migrations by filename, so a renamed file runs again.
4. **Secrets and private data.** Never print, commit or quote the contents of
   `.dev.vars*` files, tokens, or production records. Use names only, never
   values.
5. **Branching.** Always start from the latest `main` on a short-lived
   `feat/`, `fix/`, `docs/` or `chore/` branch. Never work directly on `main` or
   `preview`.
6. **Accuracy over confidence.** If you didn't verify something, say so. Report
   test failures exactly as they happened.

## Phase 1: Read the project's own documentation

Read these in full, in this order, and take notes as you go:

1. `AGENTS.md`: rules for AI agents.
2. `CONTRIBUTING.md`: workflow, implementation expectations, PR standards.
3. `README.md`: stack, branch strategy, local setup, and the file-structure
   map.
4. `TESTING.md`: Vitest in the real workerd runtime, unit and integration layout.
5. `AUTHORIZATION.md`: roles (guest/member/moderator/admin), the required
   Worker pattern for protected handlers, CSRF, and privileged-action audit.
6. `DEPLOY.md`: the two Workers, shared bindings, crons, workflows. This is for
   understanding only. Do not run anything in it.
7. `SECURITY.md`, then skim `ROADMAP.md` and the top of `CHANGELOG.md`.
8. `.github/pull_request_template.md` and `.github/workflows/validate.yml`, so
   you know what reviewers and CI expect.
9. `migrations/README.md`: how Wrangler orders and tracks migrations, the
   legacy reused numbers, and how to pick a new number.
10. `design-system/SKILL.md` and `design-system/readme.md`: brand rules for any
   UI work. Examples: OASIS is always all caps, one green primary button per
   view, and severity is the only colored descriptor.
11. Skim `docs/` and `Product/` to see what features are in flight.

## Phase 2: Map the code

Build a working mental model. Use the README's file-structure map as your
starting point, but confirm it against the real code. If a module, handler or
page exists that the map doesn't mention, or the map describes one wrongly,
note it as doc drift.

- **Worker entry and routing:** `worker/index.ts`. Find how routes dispatch,
  where `fetch` and `scheduled` are exported, and which Workflow classes are
  exported.
- **Cross-cutting modules:** `worker/security.ts` (headers, CORS, CSRF, rate
  limiting), `worker/validation.ts`, `worker/authorization.ts`, `worker/db.ts`,
  `worker/types.ts` (the `Env` interface: list every binding by name).
- **Sync engine:** `worker/sync.ts`, `canonicalSync.ts`, `syncJobs.ts`,
  `scheduledJobs.ts` and the `*Workflow.ts` files. Explain how GitHub data
  flows into D1 and which cron runs what.
- **Handlers:** `worker/handlers/`. For each, note its routes, auth requirement
  (anonymous, signed in, or role) and whether it mutates state.
- **Frontend:** `src/main.tsx`, `src/App.tsx` (routes), `src/context/`,
  `src/pages/` and `src/pages/workspace/`, `src/components/` (especially
  `PRPanel/`), and `src/lib/`.
- **Data:** `schema.sql`, `migrations/` and `seeds/`. Summarize the core tables
  and how they relate. Run the command below to see the next free migration
  number, and report any collisions it finds:

  ```bash
  git fetch origin && npm run check:migrations -- --against origin/main --against origin/preview
  ```
- **Tests:** `tests/worker/unit`, `tests/worker/integration` (especially
  `helpers.ts`), and `tests/frontend`.

Read `git log --oneline -40` and skim recent merged PR titles to learn the
current focus and commit style.

## Phase 3: Verify my local environment

Check each item and report pass, fail or missing with the exact output. Never
create, request or handle credentials for me. Tell me what I need and how to
get it.

1. Node and npm versions. `git status` and the current branch.
2. `npm ci`. Report whether it succeeds.
3. `npm run check`. This runs the migration-name check, the full test suite
   and both builds. The tests use fake secrets from `wrangler.test.toml`, so
   they run without real credentials. Report the pass and fail counts.
4. **Local secrets.** Check whether `.dev.vars` exists. **Don't open it or
   print its values.** Compare only the variable *names* that are set, for
   example with `grep -o '^[A-Z_]*=' .dev.vars`, against the **Required**
   section of `.dev.vars.example`. If the file is missing or incomplete, walk me
   through creating it: `cp .dev.vars.example .dev.vars`, then fill in each
   value myself by following the comments in that file. That means my own
   GitHub OAuth App, my own read-only GitHub token, and random values from
   `openssl rand -hex 32`. I should never be given preview or production
   secrets, and you should never ask me to paste secret values into this chat.
5. Once `.dev.vars` has every required name: `npm run db:seed` (local only),
   then `npm run dev`. Confirm that `http://localhost:8787` serves the app and
   that `GET /api/auth/me` responds. Then ask me to try "Sign in with GitHub" in
   the browser, which tests the OAuth App and `TOKEN_ENCRYPTION_KEY`. Stop the
   server afterwards.

## Phase 4: Write the memory file

Create a project memory file your tool loads automatically at session start.
Choose the file for your tool:

- **Claude Code:** `CLAUDE.md` at the repo root. Its first line must be
  `@AGENTS.md` so the shared contract is always imported. Put personal notes
  that only apply to my machine in `CLAUDE.local.md`.
- **Cursor:** `.cursor/rules/oasis.mdc` (set it to always apply).
- **Other agents:** whatever file your tool loads automatically. Tell me which
  file you chose.

**Don't commit this file.** Leave it untracked unless I decide to propose it
upstream in a `docs/` PR. Keep it short, around 150 lines at most, and full of
facts. It should be a map that links to the canonical docs, not a copy of
them. Include:

1. **What OASIS is**, in 3 sentences, plus Impact, Credibility and Village.
2. **Architecture at a glance:** SPA, Worker, D1, KV and Workflows. List the
   bindings by name, the crons and what each does, and the two environments.
3. **Code map:** where to find routing, auth, CSRF, validation, sync, each
   handler group, frontend routes, and the PR panel. Use `path:symbol` pointers.
4. **Commands:** dev, seed, targeted tests (`test:unit`, `test:int`, single
   file), `check`. Mark the commands that are forbidden without explicit
   approval.
5. **Non-negotiables:** the authority boundary, the shared prod database,
   server-side authorization using the `AUTHORIZATION.md` pattern, CSRF on
   cookie-authenticated mutations, `schema.sql` updated with every migration, no
   individual user identification in analytics, no `dist/` or `dist-worker/` in
   commits, the design-system rules for UI work, and the PR template's
   AI-disclosure section.
6. **Recipes:** short checklists for (a) adding a new API endpoint end to end
   (handler, route, auth, validation, test), (b) adding a D1 migration, (c)
   adding a Workspace tab or UI component, (d) the branch → PR → `main` vs.
   `preview` promotion decision.
7. **Gotchas:** surprises you found in Phases 2 and 3, such as doc and code
   drift, migration-number collisions with in-flight branches, setup steps
   that failed, and slow or flaky tests.
8. **Open questions:** things you couldn't work out that I should ask a
   maintainer.

## Phase 5: Report back and quiz me

Finish with:

- A summary of no more than one screen covering what you learned, the
  environment check results, and the path of the memory file you wrote.
- Any doc or code drift worth reporting upstream as a `docs/` issue. Draft it,
  don't file it.
- Three **good first issues**: small, low-risk changes that would teach me the
  codebase. You may check open issues read-only with `gh issue list --repo
  owasp-oasis/owasp-oasis-app` if `gh` is available.
- Five short questions to check *my* understanding of the architecture, the
  auth model and the deployment boundary.

From now on, when you learn something non-obvious and lasting about this
project, offer to add it to the memory file. Update or remove entries that
become wrong, so the file stays accurate.
