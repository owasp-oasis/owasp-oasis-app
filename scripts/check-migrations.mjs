#!/usr/bin/env node
/**
 * Guard D1 migration filenames.
 *
 * Wrangler records each applied migration by its full filename in the
 * `d1_migrations` table and applies unapplied files in filename order. Renaming
 * a file that has already been applied makes Wrangler apply it again, and
 * preview and production share one D1 database. So historical files must never
 * be renamed, and every new migration needs a number no other file uses.
 *
 * Usage:
 *   node scripts/check-migrations.mjs                       # check this checkout
 *   node scripts/check-migrations.mjs --against origin/preview [--against <ref>...]
 *       # also report numbers already used on other branches (run `git fetch` first)
 *
 * See migrations/README.md.
 */
import { readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = path.join(root, 'migrations');
const NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

// Numbers that were reused before this check existed. These files are already
// applied to the shared database and must keep their names. Do not add to this
// list for new work: choose the next free number instead.
const LEGACY_SHARED_NUMBERS = new Map([
  ['0007', ['0007_sync_job_observability.sql', '0007_teams.sql']],
  ['0008', ['0008_bounded_canonical_sync.sql', '0008_team_logos.sql']],
  ['0009', ['0009_team_badges.sql', '0009_user_roles.sql']],
  ['0010', ['0010_admin_analytics.sql', '0010_public_team_badges.sql']],
  ['0011', ['0011_historical_analytics_backfill.sql', '0011_team_media.sql']],
  ['0016', ['0016_welcome_email_deliveries.sql', '0016_workspace_preferences.sql']],
]);

function groupByNumber(files) {
  const groups = new Map();
  for (const file of files) {
    const number = file.slice(0, 4);
    groups.set(number, [...(groups.get(number) ?? []), file]);
  }
  return groups;
}

function isLegacyGroup(number, files) {
  const allowed = LEGACY_SHARED_NUMBERS.get(number);
  return Boolean(allowed) && files.every((file) => allowed.includes(file));
}

function filesOnRef(ref) {
  const out = execFileSync('git', ['ls-tree', '--name-only', `${ref}`, 'migrations/'], {
    cwd: root,
    encoding: 'utf8',
  });
  return out.split('\n').map((line) => path.basename(line)).filter((name) => name.endsWith('.sql'));
}

const refs = [];
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--against' && process.argv[i + 1]) refs.push(process.argv[++i]);
  else {
    console.error(`Unknown argument: ${process.argv[i]}`);
    process.exit(2);
  }
}

const errors = [];
const local = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).sort();

for (const file of local) {
  if (!NAME.test(file)) {
    errors.push(`${file}: name must match NNNN_lower_snake_case.sql`);
  }
}

for (const [number, files] of groupByNumber(local.filter((f) => NAME.test(f)))) {
  if (files.length > 1 && !isLegacyGroup(number, files)) {
    errors.push(`number ${number} is used by more than one file: ${files.join(', ')}`);
  }
}

let highest = Math.max(0, ...local.filter((f) => NAME.test(f)).map((f) => Number(f.slice(0, 4))));

for (const ref of refs) {
  let other;
  try {
    other = filesOnRef(ref);
  } catch {
    errors.push(`could not read migrations on ${ref} (run git fetch first?)`);
    continue;
  }
  const otherByNumber = groupByNumber(other.filter((f) => NAME.test(f)));
  for (const file of local.filter((f) => NAME.test(f))) {
    const number = file.slice(0, 4);
    const clashes = (otherByNumber.get(number) ?? []).filter((o) => o !== file);
    if (clashes.length && !isLegacyGroup(number, [file, ...clashes])) {
      errors.push(`${file} reuses number ${number}, already taken on ${ref} by ${clashes.join(', ')}`);
    }
  }
  highest = Math.max(highest, ...other.filter((f) => NAME.test(f)).map((f) => Number(f.slice(0, 4))));
}

const next = String(highest + 1).padStart(4, '0');
if (errors.length) {
  console.error('Migration check failed:');
  for (const error of errors) console.error(`  - ${error}`);
  console.error(`Next free number${refs.length ? ` across ${['this checkout', ...refs].join(', ')}` : ''}: ${next}`);
  console.error('Never rename a migration that has been applied anywhere. See migrations/README.md.');
  process.exit(1);
}
console.log(`Migrations OK (${local.length} files). Next free number${refs.length ? ` across ${['this checkout', ...refs].join(', ')}` : ''}: ${next}`);
