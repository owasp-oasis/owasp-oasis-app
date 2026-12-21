-- Keep each validator's decision for each candidate revision. Historical
-- rows stay intact, including NULL head_sha values that cannot be attributed
-- to a revision from existing data.
CREATE TABLE user_votes_revisioned (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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
  head_sha TEXT,
  voted_at TEXT NOT NULL
);

INSERT INTO user_votes_revisioned (
  github_login, github_user_id, pr_id, repo_name, pr_number, decision,
  vulnerability_assessment, introduced_vulnerability, security_issue_addressed,
  breaks_codebase, parent_pr_id, team_id, comment_id, head_sha, voted_at
)
SELECT github_login, github_user_id, pr_id, repo_name, pr_number, decision,
       vulnerability_assessment, introduced_vulnerability, security_issue_addressed,
       breaks_codebase, parent_pr_id, team_id, comment_id, head_sha, voted_at
  FROM user_votes;

DROP TABLE user_votes;
ALTER TABLE user_votes_revisioned RENAME TO user_votes;

CREATE INDEX idx_user_votes_login ON user_votes(github_login);
CREATE INDEX idx_user_votes_pr_revision ON user_votes(pr_id, head_sha, decision);
CREATE UNIQUE INDEX idx_user_votes_revision_identity
  ON user_votes(github_login, pr_id, head_sha) WHERE head_sha IS NOT NULL;
CREATE UNIQUE INDEX idx_user_votes_legacy_identity
  ON user_votes(github_login, pr_id) WHERE head_sha IS NULL;
