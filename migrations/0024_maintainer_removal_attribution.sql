-- Record which Steward removed a registered upstream maintainer. While set,
-- the maintainer cannot re-register themselves; the Steward or an OASIS
-- administrator clears it to allow them to reconnect.
ALTER TABLE verified_upstream_maintainers ADD COLUMN removed_by_github_user_id INTEGER;
ALTER TABLE verified_upstream_maintainers ADD COLUMN removed_by_login TEXT COLLATE NOCASE;
