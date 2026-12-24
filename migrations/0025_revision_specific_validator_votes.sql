-- Preserve the production vote projection and add separate revision evidence.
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

INSERT OR IGNORE INTO validator_revision_votes (
  github_login, github_user_id, pr_id, repo_name, pr_number, decision,
  vulnerability_assessment, introduced_vulnerability, security_issue_addressed,
  breaks_codebase, parent_pr_id, team_id, comment_id, head_sha, voted_at
)
SELECT github_login, github_user_id, pr_id, repo_name, pr_number, decision,
       vulnerability_assessment, introduced_vulnerability, security_issue_addressed,
       breaks_codebase, parent_pr_id, team_id, comment_id, head_sha, voted_at
  FROM user_votes WHERE head_sha IS NOT NULL;
