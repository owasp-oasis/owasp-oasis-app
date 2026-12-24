/**
 * Integration test helpers: D1 schema setup, session/CSRF generation, test data factories.
 * 
 * CORS Limitation (localhost in tests):
 * Integration tests run under SELF.fetch() with url = http://localhost/...
 * The ALLOWED_ORIGINS list (in security.ts) only includes production/preview HTTPS domains.
 * Tests do NOT receive CORS headers (Access-Control-Allow-Origin, etc.).
 * This is acceptable because:
 *   1. Tests validate JSON payloads, not CORS behavior
 *   2. CORS behavior is tested explicitly in router.test.ts by passing valid Origin headers
 *   3. The CORS limitation is documented here for future maintainers
 */

import type { Env } from '../../../worker/types.js';
import { encryptToken } from '../../../worker/security.js';

// ─── SCHEMA SETUP ────────────────────────────────────────────────

/**
 * Applies the full D1 schema to the test database.
 * Must be called in beforeAll() or beforeEach() depending on isolation mode.
 */
export async function applySchema(env: Env): Promise<void> {
  const schema = `
CREATE TABLE IF NOT EXISTS workspace_preferences (github_login TEXT PRIMARY KEY, settings TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings)), updated_at TEXT NOT NULL);
-- Registrations and applications
CREATE TABLE IF NOT EXISTS registrations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL DEFAULT '',
  email      TEXT    NOT NULL UNIQUE,
  github     TEXT    DEFAULT '',
  role       TEXT    DEFAULT '',
  ip_hash    TEXT    NOT NULL,
  created_at TEXT    NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS applications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT NOT NULL,
  name       TEXT NOT NULL,
  github     TEXT DEFAULT '',
  org        TEXT DEFAULT '',
  why        TEXT DEFAULT '',
  role       TEXT NOT NULL,
  ip_hash    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  UNIQUE(email, role)
);

CREATE INDEX IF NOT EXISTS idx_registrations_email  ON registrations(email);
CREATE INDEX IF NOT EXISTS idx_registrations_github ON registrations(github);
CREATE INDEX IF NOT EXISTS idx_applications_email   ON applications(email);
CREATE INDEX IF NOT EXISTS idx_applications_role    ON applications(role);

CREATE TABLE IF NOT EXISTS hubspot_sync_queue (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  source_type     TEXT NOT NULL CHECK(source_type IN ('registration', 'application')),
  source_key      TEXT NOT NULL,
  payload_json    TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'processing', 'synced')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  locked_at       TEXT,
  last_error      TEXT,
  synced_at       TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE(source_type, source_key)
);

CREATE INDEX IF NOT EXISTS idx_hubspot_sync_pending
  ON hubspot_sync_queue(status, next_attempt_at);

-- Durable receipt: successful delivery is checkpointed before CRM tracking.
-- A sending/uncertain receipt is never automatically resent after an ambiguous outcome.
CREATE TABLE IF NOT EXISTS welcome_email_deliveries (
  email_hash TEXT NOT NULL,
  environment TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending', 'sending', 'sent', 'tracked', 'uncertain')),
  sent_at TEXT,
  tracked_at TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (email_hash, environment)
);

-- Leaderboard tables
CREATE TABLE IF NOT EXISTS repos (
  id              INTEGER PRIMARY KEY,
  name            TEXT NOT NULL,
  full_name       TEXT NOT NULL,
  description     TEXT,
  language        TEXT,
  open_prs        INTEGER DEFAULT 0,
  duplicate_count INTEGER DEFAULT 0,
  stars           INTEGER DEFAULT 0,
  upstream_url    TEXT,
  active          INTEGER NOT NULL DEFAULT 1,
  synced_at       TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_repos_active_name ON repos(name) WHERE active = 1;

CREATE TABLE IF NOT EXISTS pull_requests (
  id                      INTEGER PRIMARY KEY,
  repo_id                 INTEGER,
  repo_name               TEXT NOT NULL,
  number                  INTEGER NOT NULL,
  title                   TEXT NOT NULL,
  state                   TEXT NOT NULL DEFAULT 'open',
  author                  TEXT,
  html_url                TEXT,
  comment_count           INTEGER DEFAULT 0,
  oasis_comment_count     INTEGER DEFAULT 0,
  non_oasis_comment_count INTEGER DEFAULT 0,
  participants            INTEGER DEFAULT 0,
  consensus_accept        INTEGER DEFAULT 0,
  consensus_modify        INTEGER DEFAULT 0,
  consensus_reject        INTEGER DEFAULT 0,
  consensus_duplicate     INTEGER DEFAULT 0,
  duplicate_of            INTEGER DEFAULT NULL,
  closed_as_duplicate     INTEGER DEFAULT 0,
  merged_upstream         INTEGER DEFAULT 0,
  head_sha                TEXT,
  merged_at               TEXT,
  created_at              TEXT,
  updated_at              TEXT,
  severity                TEXT CHECK (severity IS NULL OR severity IN ('low', 'medium', 'high', 'critical')),
  detection_tool          TEXT,
  synced_at               TEXT,
  deleted                 INTEGER DEFAULT 0,
  deleted_at              TEXT,
  UNIQUE(repo_id, number),
  FOREIGN KEY (repo_id) REFERENCES repos(id)
);

CREATE INDEX IF NOT EXISTS idx_pull_requests_repo_current ON pull_requests(repo_id, deleted);

CREATE TABLE IF NOT EXISTS contributors (
  login                  TEXT PRIMARY KEY,
  avatar_url             TEXT,
  prs_worked             INTEGER DEFAULT 0,
  total_interactions     INTEGER DEFAULT 0,
  non_oasis_interactions INTEGER DEFAULT 0,
  reactions_received     INTEGER DEFAULT 0,
  reactions_given        INTEGER DEFAULT 0,
  accepts                INTEGER DEFAULT 0,
  modifies               INTEGER DEFAULT 0,
  rejects                INTEGER DEFAULT 0,
  duplicates             INTEGER DEFAULT 0,
  comment_score          REAL    DEFAULT 0,
  peer_score             REAL    DEFAULT 0,
  reaction_score         REAL    DEFAULT 0,
  trust_score            REAL    DEFAULT 0,
  base_reputation        REAL    DEFAULT 0,
  modified_reputation    REAL    DEFAULT 0,
  rank_90d               INTEGER,
  rank_90d_oldest_activity TEXT,
  synced_at              TEXT
);

CREATE TABLE IF NOT EXISTS pr_comments (
  id            INTEGER PRIMARY KEY,
  pr_id         INTEGER NOT NULL,
  repo_name     TEXT    NOT NULL,
  pr_number     INTEGER NOT NULL,
  login         TEXT    NOT NULL,
  decision      TEXT,
  vulnerability_assessment TEXT CHECK (vulnerability_assessment IN ('yes', 'no', 'hardening', 'not_enough_information', 'duplicate')),
  introduced_vulnerability TEXT CHECK (introduced_vulnerability IN ('yes', 'no', 'unknown')),
  security_issue_addressed TEXT CHECK (security_issue_addressed IN ('yes', 'no', 'needs_modification', 'not_enough_information')),
  breaks_codebase TEXT CHECK (breaks_codebase IN ('yes', 'no', 'unknown')),
  duplicate_of  INTEGER DEFAULT NULL,
  created_at    TEXT    NOT NULL,
  pr_created_at TEXT    NOT NULL,
  FOREIGN KEY (pr_id) REFERENCES pull_requests(id)
);

CREATE TABLE IF NOT EXISTS comment_reactions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  comment_id  INTEGER NOT NULL,
  reactor     TEXT    NOT NULL,
  content     TEXT    NOT NULL,
  is_positive INTEGER NOT NULL,
  UNIQUE(comment_id, reactor, content),
  FOREIGN KEY (comment_id) REFERENCES pr_comments(id)
);

CREATE INDEX IF NOT EXISTS idx_pr_comments_login        ON pr_comments(login);
CREATE INDEX IF NOT EXISTS idx_pr_comments_created_at   ON pr_comments(created_at);
CREATE INDEX IF NOT EXISTS idx_pr_comments_pr_id        ON pr_comments(pr_id);
CREATE INDEX IF NOT EXISTS idx_comment_reactions_comment ON comment_reactions(comment_id);
CREATE INDEX IF NOT EXISTS idx_comment_reactions_reactor ON comment_reactions(reactor);

CREATE TABLE IF NOT EXISTS pr_participants (
  pr_id                  INTEGER NOT NULL,
  repo_name              TEXT NOT NULL,
  pr_number              INTEGER NOT NULL,
  login                  TEXT NOT NULL,
  interactions           INTEGER DEFAULT 0,
  non_oasis_interactions INTEGER DEFAULT 0,
  decision               TEXT,
  reactions_received     INTEGER DEFAULT 0,
  PRIMARY KEY (pr_id, login)
);

CREATE TABLE IF NOT EXISTS sync_state (
  key   TEXT PRIMARY KEY,
  value TEXT
);

INSERT OR IGNORE INTO sync_state (key, value) VALUES ('last_synced_at',   '2020-01-01T00:00:00Z');
INSERT OR IGNORE INTO sync_state (key, value) VALUES ('sync_running',     '0');
INSERT OR IGNORE INTO sync_state (key, value) VALUES ('last_manual_sync', '2020-01-01T00:00:00Z');
INSERT OR IGNORE INTO sync_state (key, value) VALUES ('canonical_sync_enabled', '1');
INSERT OR IGNORE INTO sync_state (key, value) VALUES ('canonical_pipeline_run_id', '');
INSERT OR IGNORE INTO sync_state (key, value) VALUES ('canonical_pipeline_phase', 'idle');
INSERT OR IGNORE INTO sync_state (key, value) VALUES ('canonical_pipeline_updated_at', '2020-01-01T00:00:00Z');

CREATE TABLE IF NOT EXISTS sync_pipeline_locks (
  lock_key TEXT PRIMARY KEY, pipeline_run_id TEXT NOT NULL, acquired_at TEXT NOT NULL,
  lease_expires_at TEXT NOT NULL
);

-- Auth tables
CREATE TABLE IF NOT EXISTS user_sessions (
  session_id     TEXT PRIMARY KEY,
  github_user_id INTEGER,
  github_login   TEXT NOT NULL,
  avatar_url     TEXT,
  created_at     TEXT NOT NULL,
  expires_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_roles (
  github_user_id INTEGER PRIMARY KEY,
  github_login TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'moderator', 'member', 'guest')),
  assigned_by_github_user_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_roles_login ON user_roles(github_login COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS privileged_action_audit (
  id TEXT PRIMARY KEY, github_user_id INTEGER, github_login TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'moderator', 'member', 'guest')),
  action TEXT NOT NULL, target_type TEXT, target_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('accepted', 'succeeded', 'failed', 'rejected')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_privileged_action_audit_created ON privileged_action_audit(created_at DESC);

INSERT OR IGNORE INTO user_roles (
  github_user_id, github_login, role, assigned_by_github_user_id, created_at, updated_at
) VALUES (7505051, 'humor4fun', 'admin', 7505051, '2026-09-02T00:00:00.000Z', '2026-09-02T00:00:00.000Z');

CREATE TABLE IF NOT EXISTS user_preferences (
  github_login         TEXT PRIMARY KEY,
  languages            TEXT,
  severities           TEXT,
  experience           TEXT,
  onboarding_version   TEXT,
  show_team_badges     INTEGER NOT NULL DEFAULT 0,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_votes (
  github_login TEXT    NOT NULL,
  github_user_id INTEGER,
  pr_id        INTEGER NOT NULL,
  repo_name    TEXT    NOT NULL,
  pr_number    INTEGER NOT NULL,
  decision     TEXT    NOT NULL,
  vulnerability_assessment TEXT CHECK (vulnerability_assessment IN ('yes', 'no', 'hardening', 'not_enough_information', 'duplicate')),
  introduced_vulnerability TEXT CHECK (introduced_vulnerability IN ('yes', 'no', 'unknown')),
  security_issue_addressed TEXT CHECK (security_issue_addressed IN ('yes', 'no', 'needs_modification', 'not_enough_information')),
  breaks_codebase TEXT CHECK (breaks_codebase IN ('yes', 'no', 'unknown')),
  parent_pr_id INTEGER DEFAULT NULL,
  team_id      INTEGER DEFAULT NULL,
  comment_id   INTEGER,
  head_sha     TEXT,
  voted_at     TEXT    NOT NULL,
  PRIMARY KEY (github_login, pr_id)
);

CREATE INDEX IF NOT EXISTS idx_user_votes_login    ON user_votes(github_login);
CREATE INDEX IF NOT EXISTS idx_user_votes_pr_revision ON user_votes(pr_id, head_sha, decision);
CREATE TABLE IF NOT EXISTS validator_revision_votes (
  github_login TEXT NOT NULL,
  github_user_id INTEGER,
  pr_id INTEGER NOT NULL,
  repo_name TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  decision TEXT NOT NULL,
  vulnerability_assessment TEXT CHECK (vulnerability_assessment IN ('yes', 'no', 'hardening', 'not_enough_information', 'duplicate')),
  introduced_vulnerability TEXT CHECK (introduced_vulnerability IN ('yes', 'no', 'unknown')),
  security_issue_addressed TEXT CHECK (security_issue_addressed IN ('yes', 'no', 'needs_modification', 'not_enough_information')),
  breaks_codebase TEXT CHECK (breaks_codebase IN ('yes', 'no', 'unknown')),
  parent_pr_id INTEGER DEFAULT NULL,
  team_id INTEGER DEFAULT NULL,
  comment_id INTEGER,
  head_sha TEXT NOT NULL,
  voted_at TEXT NOT NULL,
  PRIMARY KEY (github_login, pr_id, head_sha)
);

CREATE INDEX IF NOT EXISTS idx_validator_revision_votes_pr_sha
  ON validator_revision_votes(pr_id, head_sha, decision);
CREATE INDEX IF NOT EXISTS idx_user_sessions_login ON user_sessions(github_login);
CREATE INDEX IF NOT EXISTS idx_user_sessions_github_user_id ON user_sessions(github_user_id);

CREATE TABLE IF NOT EXISTS teams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  membership_mode TEXT NOT NULL DEFAULT 'invite_only' CHECK(membership_mode IN ('invite_only', 'request')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived', 'suspended')),
  owner_login TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  archived_at TEXT,
  suspended_at TEXT,
  logo_key TEXT NOT NULL DEFAULT 'initials',
  logo_image_data TEXT,
  banner_image_data TEXT
);
CREATE TABLE IF NOT EXISTS team_memberships (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL,
  github_login TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('owner', 'admin', 'member')),
  joined_at TEXT NOT NULL,
  left_at TEXT,
  left_reason TEXT,
  FOREIGN KEY (team_id) REFERENCES teams(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_memberships_current ON team_memberships(team_id, github_login) WHERE left_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_team_memberships_login ON team_memberships(github_login, left_at);
CREATE TABLE IF NOT EXISTS team_invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL,
  invitee_login TEXT NOT NULL,
  invited_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'accepted', 'declined', 'revoked')),
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  FOREIGN KEY (team_id) REFERENCES teams(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_invites_pending ON team_invites(team_id, invitee_login) WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS team_join_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL,
  requester_login TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'accepted', 'declined', 'cancelled')),
  created_at TEXT NOT NULL,
  resolved_by TEXT,
  resolved_at TEXT,
  FOREIGN KEY (team_id) REFERENCES teams(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_join_requests_pending ON team_join_requests(team_id, requester_login) WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS team_repositories (
  team_id INTEGER NOT NULL,
  repo_id INTEGER NOT NULL,
  added_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (team_id, repo_id),
  FOREIGN KEY (team_id) REFERENCES teams(id),
  FOREIGN KEY (repo_id) REFERENCES repos(id)
);
CREATE TABLE IF NOT EXISTS team_ownership_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL,
  proposed_owner TEXT NOT NULL,
  proposed_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'accepted', 'declined', 'cancelled')),
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  FOREIGN KEY (team_id) REFERENCES teams(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_ownership_transfers_pending ON team_ownership_transfers(team_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_user_votes_team ON user_votes(team_id, voted_at);
CREATE TABLE IF NOT EXISTS team_badge_settings (
  team_id INTEGER PRIMARY KEY,
  contribution_threshold INTEGER NOT NULL DEFAULT 5 CHECK(contribution_threshold IN (3, 5, 10, 25)),
  public_display INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (team_id) REFERENCES teams(id)
);
CREATE TABLE IF NOT EXISTS team_badges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL,
  github_login TEXT NOT NULL,
  badge_key TEXT NOT NULL CHECK(badge_key IN ('membership', 'contributor_milestone')),
  qualifying_count INTEGER NOT NULL DEFAULT 0,
  threshold INTEGER,
  awarded_at TEXT NOT NULL,
  UNIQUE(team_id, github_login, badge_key),
  FOREIGN KEY (team_id) REFERENCES teams(id)
);
CREATE INDEX IF NOT EXISTS idx_team_badges_login ON team_badges(github_login, awarded_at);

CREATE TABLE IF NOT EXISTS validation_requests (
  pr_id              INTEGER PRIMARY KEY,
  requested_at       TEXT NOT NULL,
  request_source     TEXT NOT NULL DEFAULT 'workspace_sync',
  status             TEXT NOT NULL DEFAULT 'open',
  badge_eligible     INTEGER NOT NULL DEFAULT 1,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  FOREIGN KEY (pr_id) REFERENCES pull_requests(id)
);

CREATE INDEX IF NOT EXISTS idx_validation_requests_eligibility
  ON validation_requests(badge_eligible, requested_at);

CREATE TABLE IF NOT EXISTS maintainer_decisions (
  id TEXT PRIMARY KEY,
  pr_id INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('changes_requested', 'accepted', 'declined')),
  reason TEXT NOT NULL,
  head_sha TEXT,
  github_user_id INTEGER,
  github_login TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (pr_id) REFERENCES pull_requests(id)
);
CREATE INDEX IF NOT EXISTS idx_maintainer_decisions_pr_created
  ON maintainer_decisions(pr_id, created_at DESC);

CREATE TABLE IF NOT EXISTS upstream_submissions (
  id TEXT PRIMARY KEY,
  source_pr_id INTEGER NOT NULL,
  upstream_full_name TEXT NOT NULL,
  upstream_default_branch TEXT NOT NULL,
  upstream_pr_id INTEGER,
  upstream_pr_number INTEGER,
  upstream_pr_node_id TEXT,
  upstream_pr_url TEXT,
  head_repo_full_name TEXT NOT NULL,
  head_branch TEXT NOT NULL,
  validated_head_sha TEXT NOT NULL,
  base_branch TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending', 'open', 'changes_requested', 'merged', 'closed', 'failed')),
  close_reason TEXT,
  close_reason_text TEXT,
  last_review_state TEXT,
  last_reviewed_by TEXT,
  last_reviewed_at TEXT,
  last_review_url TEXT,
  submitted_by_github_id INTEGER,
  submitted_by_login TEXT NOT NULL,
  submitted_at TEXT,
  last_synced_at TEXT,
  error_summary TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (source_pr_id) REFERENCES pull_requests(id)
);
CREATE INDEX IF NOT EXISTS idx_upstream_submissions_source_updated
  ON upstream_submissions(source_pr_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS verified_upstream_maintainers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  oasis_repo_id INTEGER NOT NULL,
  upstream_repo_github_id INTEGER NOT NULL,
  upstream_full_name TEXT NOT NULL,
  github_user_id INTEGER NOT NULL,
  github_login TEXT NOT NULL,
  github_name TEXT,
  github_permission TEXT NOT NULL CHECK (github_permission IN ('maintain', 'admin')),
  verified_at TEXT NOT NULL,
  removed_at TEXT,
  removed_by_github_user_id INTEGER,
  removed_by_login TEXT COLLATE NOCASE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (oasis_repo_id) REFERENCES repos(id),
  UNIQUE(oasis_repo_id, github_user_id)
);
CREATE INDEX IF NOT EXISTS idx_verified_maintainers_active ON verified_upstream_maintainers(oasis_repo_id, removed_at, github_user_id);
CREATE TABLE IF NOT EXISTS repository_stewards (
  oasis_repo_id INTEGER PRIMARY KEY,
  github_user_id INTEGER NOT NULL,
  github_login TEXT NOT NULL COLLATE NOCASE,
  github_name TEXT,
  assigned_by_github_user_id INTEGER NOT NULL,
  assigned_by_login TEXT NOT NULL COLLATE NOCASE,
  assigned_at TEXT NOT NULL,
  FOREIGN KEY (oasis_repo_id) REFERENCES repos(id)
);
CREATE TABLE IF NOT EXISTS repository_stewardship_requests (
  id TEXT PRIMARY KEY,
  oasis_repo_id INTEGER NOT NULL,
  requester_github_user_id INTEGER NOT NULL,
  requester_login TEXT NOT NULL COLLATE NOCASE,
  requester_name TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'declined')),
  reviewed_by_github_user_id INTEGER,
  reviewed_by_login TEXT COLLATE NOCASE,
  requested_at TEXT NOT NULL,
  reviewed_at TEXT,
  FOREIGN KEY (oasis_repo_id) REFERENCES repos(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_repo_stewardship_one_pending ON repository_stewardship_requests(oasis_repo_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_repo_stewardship_requester ON repository_stewardship_requests(requester_github_user_id, requested_at DESC);
CREATE TABLE IF NOT EXISTS repository_role_assignments (
  id TEXT PRIMARY KEY,
  oasis_repo_id INTEGER NOT NULL,
  github_user_id INTEGER NOT NULL,
  github_login TEXT NOT NULL COLLATE NOCASE,
  github_name TEXT,
  role_name TEXT NOT NULL COLLATE NOCASE,
  role_description TEXT NOT NULL DEFAULT '',
  assigned_by_github_user_id INTEGER NOT NULL,
  assigned_by_login TEXT NOT NULL COLLATE NOCASE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  removed_at TEXT,
  removed_by_github_user_id INTEGER,
  removed_by_login TEXT COLLATE NOCASE,
  FOREIGN KEY (oasis_repo_id) REFERENCES repos(id),
  CHECK (length(role_name) BETWEEN 2 AND 80)
);
CREATE INDEX IF NOT EXISTS idx_repository_role_assignments_repo ON repository_role_assignments(oasis_repo_id, role_name COLLATE NOCASE, removed_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_repository_role_assignments_active_unique ON repository_role_assignments(oasis_repo_id, github_user_id, role_name COLLATE NOCASE) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_upstream_submissions_active_source
  ON upstream_submissions(source_pr_id)
  WHERE status IN ('pending', 'open', 'changes_requested');
CREATE UNIQUE INDEX IF NOT EXISTS idx_upstream_submissions_external_pr
  ON upstream_submissions(upstream_full_name, upstream_pr_number)
  WHERE upstream_pr_number IS NOT NULL;

CREATE TABLE IF NOT EXISTS sync_job_runs (
  id TEXT PRIMARY KEY, pipeline_run_id TEXT, workflow_instance_id TEXT,
  job_key TEXT NOT NULL, label TEXT NOT NULL, category TEXT NOT NULL,
  trigger_type TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL,
  started_at TEXT NOT NULL, finished_at TEXT, duration_ms INTEGER,
  expected_items INTEGER NOT NULL DEFAULT 0, completed_items INTEGER NOT NULL DEFAULT 0,
  failed_items INTEGER NOT NULL DEFAULT 0, metrics_json TEXT NOT NULL DEFAULT '{}',
  error_code TEXT, error_summary TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sync_job_runs_job_started ON sync_job_runs(job_key, started_at DESC);

CREATE TABLE IF NOT EXISTS sync_job_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, job_run_id TEXT NOT NULL,
  event_type TEXT NOT NULL, entity_type TEXT, entity_id TEXT, attempt INTEGER,
  response_status INTEGER, message TEXT, details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_work_items (
  id TEXT PRIMARY KEY, pipeline_run_id TEXT NOT NULL, job_run_id TEXT NOT NULL,
  job_key TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}', cursor TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending', 'leased', 'succeeded', 'failed', 'deferred')),
  attempts INTEGER NOT NULL DEFAULT 0, leased_at TEXT, lease_expires_at TEXT,
  last_error_code TEXT, last_error_summary TEXT, created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL, UNIQUE(pipeline_run_id, job_key, entity_type, entity_id)
);

CREATE TABLE IF NOT EXISTS sync_daily_budgets (
  budget_date TEXT NOT NULL, budget_key TEXT NOT NULL, label TEXT NOT NULL,
  unit TEXT NOT NULL, configured_limit INTEGER, consumed INTEGER NOT NULL DEFAULT 0,
  reserved INTEGER NOT NULL DEFAULT 0, deferred INTEGER NOT NULL DEFAULT 0,
  remaining INTEGER, reset_at TEXT, updated_at TEXT NOT NULL,
  PRIMARY KEY(budget_date, budget_key)
);

CREATE TABLE IF NOT EXISTS analytics_daily_routes (
  metric_date TEXT NOT NULL, route_key TEXT NOT NULL, page_views INTEGER NOT NULL DEFAULT 0,
  navigation_count INTEGER NOT NULL DEFAULT 0, load_ms_sum INTEGER NOT NULL DEFAULT 0,
  load_ms_max INTEGER NOT NULL DEFAULT 0, response_2xx INTEGER NOT NULL DEFAULT 0,
  response_3xx INTEGER NOT NULL DEFAULT 0, response_4xx INTEGER NOT NULL DEFAULT 0,
  response_5xx INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
  PRIMARY KEY(metric_date, route_key)
);

CREATE TABLE IF NOT EXISTS analytics_daily_cloudflare (
  metric_date TEXT PRIMARY KEY, requests_estimate INTEGER NOT NULL DEFAULT 0,
  visits_estimate INTEGER NOT NULL DEFAULT 0, response_bytes INTEGER NOT NULL DEFAULT 0,
  response_2xx INTEGER NOT NULL DEFAULT 0, response_3xx INTEGER NOT NULL DEFAULT 0,
  response_4xx INTEGER NOT NULL DEFAULT 0, response_5xx INTEGER NOT NULL DEFAULT 0,
  cache_hits_estimate INTEGER NOT NULL DEFAULT 0, cache_misses_estimate INTEGER NOT NULL DEFAULT 0,
  sample_interval REAL, source_is_estimated INTEGER NOT NULL DEFAULT 1, collected_at TEXT NOT NULL,
  source_dataset TEXT NOT NULL DEFAULT 'adaptive', visits_available INTEGER NOT NULL DEFAULT 1,
  statuses_available INTEGER NOT NULL DEFAULT 1, cache_available INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS analytics_collection_days (
  metric_date TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
  started_at TEXT, finished_at TEXT, error_summary TEXT, updated_at TEXT NOT NULL,
  source_dataset TEXT NOT NULL DEFAULT 'adaptive'
);

CREATE TABLE IF NOT EXISTS analytics_dataset_capabilities (
  dataset_key TEXT PRIMARY KEY, enabled INTEGER NOT NULL, not_older_than_seconds INTEGER,
  max_duration_seconds INTEGER, max_page_size INTEGER, available_fields_json TEXT NOT NULL DEFAULT '[]',
  checked_at TEXT NOT NULL, error_summary TEXT
);

CREATE TABLE IF NOT EXISTS analytics_daily_engagement (
  metric_date TEXT NOT NULL, repo_id INTEGER NOT NULL, review_opens INTEGER NOT NULL DEFAULT 0,
  review_closes INTEGER NOT NULL DEFAULT 0, active_seconds INTEGER NOT NULL DEFAULT 0,
  votes_submitted INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
  PRIMARY KEY(metric_date, repo_id)
);

CREATE TABLE IF NOT EXISTS analytics_event_receipts (
  event_id TEXT PRIMARY KEY, event_date TEXT NOT NULL, expires_at TEXT NOT NULL
);
  `;

  // Split by semicolon and execute each statement
  for (const stmt of schema.split(';').map(s => s.trim()).filter(Boolean)) {
    await env.DB.prepare(stmt).run();
  }
}

// ─── DATABASE CLEANUP ────────────────────────────────────────────

/**
 * Deletes all rows from all tables (for per-test isolation).
 * Use in beforeEach() to ensure clean state between tests.
 */
export async function cleanDB(env: Env): Promise<void> {
  const tables = [
    'repository_role_assignments',
    'repository_stewardship_requests',
    'repository_stewards',
    'team_badges',
    'team_badge_settings',
    'team_ownership_transfers',
    'team_repositories',
    'team_join_requests',
    'team_invites',
    'team_memberships',
    'teams',
    'analytics_dataset_capabilities',
    'analytics_event_receipts',
    'analytics_daily_engagement',
    'analytics_collection_days',
    'analytics_daily_cloudflare',
    'analytics_daily_routes',
    'sync_work_items',
    'sync_job_events',
    'sync_job_runs',
    'sync_daily_budgets',
    'sync_pipeline_locks',
    'hubspot_sync_queue',
    'welcome_email_deliveries',
    'validator_revision_votes',
    'user_votes',
    'validation_requests',
    'verified_upstream_maintainers',
    'upstream_submissions',
    'maintainer_decisions',
    'user_preferences', 'workspace_preferences',
    'user_sessions',
    'privileged_action_audit',
    'comment_reactions',
    'pr_comments',
    'pr_participants',
    'pull_requests',
    'contributors',
    'repos',
    'registrations',
    'applications',
  ];

  // Batch delete all rows
  const stmts = tables.map(table => `DELETE FROM ${table}`);
  await env.DB.prepare(stmts.join('; ')).run();

  await env.DB.prepare(`
    DELETE FROM user_roles;
    INSERT INTO user_roles (
      github_user_id, github_login, role, assigned_by_github_user_id, created_at, updated_at
    ) VALUES (7505051, 'humor4fun', 'admin', 7505051, '2026-09-02T00:00:00.000Z', '2026-09-02T00:00:00.000Z');
  `).run();

  // Reset sync_state to defaults
  await env.DB.prepare(`
    DELETE FROM sync_state;
    INSERT INTO sync_state (key, value) VALUES
      ('last_synced_at', '2020-01-01T00:00:00Z'),
      ('sync_running', '0'),
      ('last_manual_sync', '2020-01-01T00:00:00Z'),
      ('canonical_sync_enabled', '1'),
      ('canonical_pipeline_run_id', ''),
      ('canonical_pipeline_phase', 'idle'),
      ('canonical_pipeline_updated_at', '2020-01-01T00:00:00Z');
  `).run();

  const rateLimitKeys = await env.RATE_KV.list();
  await Promise.all(rateLimitKeys.keys.map(key => env.RATE_KV.delete(key.name)));
}

// ─── SETUP MODES ────────────────────────────────────────────────

/**
 * Full per-test isolation: applies schema once, then clears DB before each test.
 * Use this for thorough test coverage (default mode).
 */
export async function setupFull(env: Env): Promise<() => Promise<void>> {
  await applySchema(env);
  return () => cleanDB(env);
}

/**
 * Per-file isolation: applies schema once, no per-test cleanup.
 * Use this for faster test runs when test independence is guaranteed.
 */
export async function setupFast(env: Env): Promise<void> {
  await applySchema(env);
}

// ─── SESSION AND AUTH HELPERS ────────────────────────────────────

/**
 * Generates a valid 64-character CSRF token.
 */
export function makeCsrf(): string {
  const arr = new Uint8Array(32);
  crypto.getRandomValues(arr);
  return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Creates a test session and returns the session + gh_token cookies as strings.
 * The token is encrypted using env.TOKEN_ENCRYPTION_KEY.
 */
export async function createTestSession(
  env: Env,
  overrides?: {
    session_id?: string;
    github_user_id?: number | null;
    github_login?: string;
    avatar_url?: string | null;
    github_token?: string;
  },
): Promise<{ sessionCookie: string; tokenCookie: string; sessionId: string; login: string }> {
  const session_id = overrides?.session_id ?? makeCsrf();
  const github_login = overrides?.github_login ?? 'test-user';
  const github_user_id = overrides?.github_user_id ?? null;
  const avatar_url = overrides?.avatar_url ?? 'https://avatars.githubusercontent.com/u/1?v=4';
  const github_token = overrides?.github_token ?? 'test-token';

  const now = new Date().toISOString();
  const expires_at = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  // Insert session into DB
  await env.DB.prepare(`
    INSERT INTO user_sessions (session_id, github_user_id, github_login, avatar_url, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).bind(session_id, github_user_id, github_login, avatar_url, now, expires_at).run();

  // Encrypt token
  const encryptedToken = await encryptToken(env.TOKEN_ENCRYPTION_KEY, github_token);

  // Return cookies as Set-Cookie formatted strings
  const sessionCookie = `__session=${session_id}; Path=/; HttpOnly; Secure; SameSite=Strict`;
  const tokenCookie = `__gh_token=${encryptedToken}; Path=/api; HttpOnly; Secure; SameSite=Strict`;

  return { sessionCookie, tokenCookie, sessionId: session_id, login: github_login };
}

/**
 * Builds a cookie header string from an array of cookie values.
 */
export function buildCookieHeader(...cookies: string[]): string {
  // Extract just the key=value part from Set-Cookie formatted strings
  return cookies
    .map(c => c.split(';')[0]) // Take only the first part before the semicolon
    .join('; ');
}

// ─── TEST DATA FACTORIES ────────────────────────────────────────

/**
 * Inserts a test repo into the database.
 */
export async function insertTestRepo(
  env: Env,
  overrides?: {
    id?: number;
    name?: string;
    language?: string | null;
    open_prs?: number;
  },
): Promise<{ id: number; name: string }> {
  const name = overrides?.name ?? 'test-repo';
  const derivedId = Array.from(name).reduce((hash, char) => ((hash * 31) + char.charCodeAt(0)) >>> 0, 7);
  const id = overrides?.id ?? derivedId;
  const language = overrides?.language ?? 'Python';
  const open_prs = overrides?.open_prs ?? 0;

  await env.DB.prepare(`
    INSERT INTO repos (id, name, full_name, language, open_prs, synced_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).bind(id, name, `owasp-oasis/${name}`, language, open_prs, new Date().toISOString()).run();

  return { id, name };
}

/**
 * Inserts a test PR into the database.
 */
export async function insertTestPR(
  env: Env,
  overrides?: {
    id?: number;
    repo_name?: string;
    repo_id?: number;
    number?: number;
    title?: string;
    state?: 'open' | 'closed';
  },
): Promise<{ id: number; repo_name: string; number: number }> {
  const id = overrides?.id ?? 1001;
  const repo_name = overrides?.repo_name ?? 'test-repo';
  const number = overrides?.number ?? 1;
  let repoRow = await env.DB.prepare(
    'SELECT id FROM repos WHERE name = ? AND active = 1 ORDER BY id DESC LIMIT 1',
  ).bind(repo_name).first<{ id: number }>();
  if (!repoRow && overrides?.repo_id === undefined) {
    repoRow = await insertTestRepo(env, { name: repo_name });
  }
  const repo_id = overrides?.repo_id ?? repoRow?.id ?? null;
  const title = overrides?.title ?? 'CWE-89 (SQL Injection) High Severity in foo.py';
  const state = overrides?.state ?? 'open';

  const now = new Date().toISOString();

  await env.DB.prepare(`
    INSERT INTO pull_requests
    (id, repo_id, repo_name, number, title, state, html_url, head_sha, created_at, updated_at, synced_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'test-head-sha', ?, ?, ?)
  `).bind(
    id,
    repo_id,
    repo_name,
    number,
    title,
    state,
    `https://github.com/owasp-oasis/${repo_name}/pull/${number}`,
    now,
    now,
    now,
  ).run();

  return { id, repo_name, number };
}

/**
 * Inserts a test registration into the database.
 */
export async function insertTestRegistration(
  env: Env,
  overrides?: {
    email?: string;
    github?: string;
    role?: string;
  },
): Promise<{ email: string; github: string }> {
  const email = overrides?.email ?? 'test@oasis-test.internal';
  const github = overrides?.github ?? 'test-user';
  const role = overrides?.role ?? 'validator';

  const now = new Date().toISOString();

  await env.DB.prepare(`
    INSERT INTO registrations (name, email, github, role, ip_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).bind('Test User', email, github, role, 'test-ip-hash', now).run();

  return { email, github };
}
