# D1 migrations

Wrangler applies the `*.sql` files in this folder to the `oasis-db` D1
database. This README is ignored because only `*.sql` files are migrations.

## How Wrangler tracks migrations

- Each applied migration is recorded by its **full filename** in the
  `d1_migrations` table.
- `wrangler d1 migrations apply` runs every file whose name is not in that
  table, in order: first by the leading number, then by the rest of the
  filename.
- **Preview and production share one database.** A migration that the preview
  deployment applies is applied to production data too.

So renaming a migration after it has been applied, even on preview, makes
Wrangler treat it as new and run it again against the shared database.
**Never rename, edit or delete a migration that has been applied anywhere.**
To change something, write a new forward migration.

## Legacy reused numbers

Before numbering was checked, parallel branches reused `0007`, `0008`, `0009`,
`0010`, `0011` and `0016`. Those pairs are all applied and **must keep their
names**. On a database that has never been migrated, each pair runs in filename
order. `scripts/check-migrations.mjs` allows exactly these pairs and nothing
else.

There is no `0017` on `main`, because `preview` already holds
`0017_validation_assessment_answers.sql`. `0018_candidate_severity.sql` was
renumbered before it was applied so it would not collide with it.

## Adding a migration

1. Find the next free number across `main`, `preview` and in-flight work:

   ```bash
   git fetch origin
   node scripts/check-migrations.mjs --against origin/main --against origin/preview
   ```

   Also look at open pull requests that touch `migrations/`. The number must be
   unused on every branch that will eventually reach `main`.
2. Name the file `NNNN_lower_snake_case.sql`, for example
   `0019_repository_notes.sql`.
3. Prefer additive, idempotent SQL (`CREATE TABLE IF NOT EXISTS`,
   `ADD COLUMN` with defaults) that the currently deployed Worker tolerates.
4. Update `schema.sql` so a fresh database matches an upgraded one.
5. Test locally with `npm run db:seed` (local only) and the relevant tests, then
   run `npm run check`. It runs `check:migrations`, as CI does.
6. Write the rollback or forward-repair plan in the pull request.

If someone else merges a migration with your number before you merge, renumber
**your unapplied file** before merging. Never renumber theirs.

Applying a migration to the remote database (`npm run migrate:*`, `npm run
deploy*`, or any `wrangler d1 ... --remote`) needs a maintainer's explicit
approval for the exact environment and command. See [`DEPLOY.md`](../DEPLOY.md).
