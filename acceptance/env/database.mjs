// Builds the SQL that turns an empty D1 database into a fresh acceptance
// database: the schema, the migration ledger, and a seed that mirrors the fake
// GitHub dataset.
//
// Neither schema.sql nor the migrations alone describe the live schema:
// schema.sql lacks some migrated tables (for example sync_job_runs), and the
// migrations assume the original base tables. Some migrations also re-add
// columns schema.sql already has. So the schema is schema.sql followed by every
// migration, statement by statement, skipping only statements that fail with
// "duplicate column name". Any other failure stops the build. The result is
// computed once in an in-memory SQLite database and emitted as one SQL file, so
// the local and cloud tiers load exactly the same thing. Every migration is then
// recorded in d1_migrations, as an upgraded database would show it.
import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';

const sqlString = value => (value === null || value === undefined ? 'NULL' : `'${String(value).replace(/'/g, "''")}'`);
const sqlValue = value => (typeof value === 'number' ? String(value) : sqlString(value));
const insert = (table, row, verb = 'INSERT') => {
  const keys = Object.keys(row);
  return `${verb} INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(k => sqlValue(row[k])).join(', ')});`;
};

// Same layout Wrangler creates for its migrations table.
export const MIGRATIONS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS d1_migrations(
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);`;

export async function migrationNames(root) {
  return (await readdir(resolve(root, 'migrations'))).filter(name => name.endsWith('.sql')).sort((a, b) => {
    const na = parseInt(a, 10);
    const nb = parseInt(b, 10);
    return na === nb ? a.localeCompare(b) : na - nb;
  });
}

/**
 * Seed rows that mirror the fake GitHub dataset: the persona roles, the fork
 * repositories and their candidate PRs, as if a sync had already run. Tests
 * that exercise sync itself reset the database and trigger it.
 */
export function seedSql(dataset, now = new Date().toISOString()) {
  const lines = ['-- Acceptance seed generated from acceptance/fixtures/github/dataset.json'];
  for (const persona of dataset.personas) {
    if (persona.role === 'member') continue; // members are the default role
    lines.push(insert('user_roles', {
      github_user_id: persona.id, github_login: persona.login, role: persona.role,
      assigned_by_github_user_id: dataset.personas[0].id, created_at: now, updated_at: now,
    }));
  }
  const openCounts = new Map();
  for (const pr of dataset.pulls) if (pr.state === 'open') openCounts.set(pr.repo, (openCounts.get(pr.repo) ?? 0) + 1);
  const repoIds = new Map();
  for (const repo of dataset.repos) {
    repoIds.set(repo.full_name, repo.id);
    lines.push(insert('repos', {
      id: repo.id, name: repo.name, full_name: repo.full_name, description: repo.description,
      language: repo.language, open_prs: openCounts.get(repo.full_name) ?? 0, stars: repo.stargazers_count ?? 0,
      upstream_url: repo.parent?.html_url ?? null, active: 1, synced_at: now,
    }));
  }
  const commentCounts = new Map();
  for (const c of dataset.comments) {
    const key = `${c.repo}#${c.number}`;
    commentCounts.set(key, (commentCounts.get(key) ?? 0) + 1);
  }
  for (const pr of dataset.pulls) {
    const repoId = repoIds.get(pr.repo);
    if (!repoId) continue;
    lines.push(insert('pull_requests', {
      id: pr.id, repo_id: repoId, repo_name: pr.repo.split('/')[1], number: pr.number, title: pr.title,
      state: pr.state, author: pr.user, html_url: `https://github.com/${pr.repo}/pull/${pr.number}`,
      comment_count: commentCounts.get(`${pr.repo}#${pr.number}`) ?? 0, head_sha: pr.head?.sha ?? null,
      merged_at: pr.merged_at, created_at: pr.created_at, updated_at: pr.updated_at, synced_at: now,
    }));
  }
  lines.push(insert('sync_state', { key: 'last_synced_at', value: now }, 'INSERT OR REPLACE'));
  lines.push(insert('sync_state', { key: 'sync_running', value: '0' }, 'INSERT OR REPLACE'));
  return lines.join('\n');
}

/**
 * schema.sql plus every migration, as a list of statements that apply cleanly
 * to an empty database. `skipped` lists the migration statements dropped
 * because schema.sql already has their column.
 */
export async function schemaStatements(root) {
  const { unstable_splitSqlQuery: split } = await import('wrangler');
  const db = new DatabaseSync(':memory:');
  const statements = [];
  const skipped = [];
  const exec = (source, statement) => {
    try {
      db.exec(statement);
      statements.push(statement);
    } catch (error) {
      if (source !== 'schema.sql' && /duplicate column name/i.test(error.message)) {
        skipped.push({ migration: source, statement: statement.replace(/\s+/g, ' ').slice(0, 120) });
        return;
      }
      throw new Error(`${source}: ${error.message}\n  in: ${statement.replace(/\s+/g, ' ').slice(0, 200)}`);
    }
  };
  for (const statement of split(await readFile(resolve(root, 'schema.sql'), 'utf8'))) if (statement.trim()) exec('schema.sql', statement);
  for (const name of await migrationNames(root)) {
    for (const statement of split(await readFile(resolve(root, 'migrations', name), 'utf8'))) if (statement.trim()) exec(name, statement);
  }
  db.close();
  return { statements, skipped };
}

/** The complete bootstrap script, as one string. */
export async function bootstrapSql(root, { dataset, seed = true, now } = {}) {
  const { statements } = await schemaStatements(root);
  const ledger = (await migrationNames(root)).map(name => insert('d1_migrations', { name }));
  const parts = [statements.map(s => `${s.trim()};`).join('\n'), MIGRATIONS_TABLE_SQL, ...ledger];
  if (seed) {
    const data = dataset ?? JSON.parse(await readFile(resolve(root, 'acceptance/fixtures/github/dataset.json'), 'utf8'));
    parts.push(seedSql(data, now));
  }
  return `${parts.join('\n\n')}\n`;
}

/** Run the bootstrap against a local D1 binding (Miniflare), statement by statement. */
export async function applyToD1(db, sql) {
  const { unstable_splitSqlQuery } = await import('wrangler');
  const statements = unstable_splitSqlQuery(sql).map(s => s.trim()).filter(Boolean);
  for (const statement of statements) await db.prepare(statement).run();
  return statements.length;
}
