-- Acceptance environment only: welcome emails are recorded here instead of being
-- sent when WELCOME_EMAIL_MODE=capture and ENVIRONMENT=acceptance. Production and
-- preview never write to this table; it stays empty in the shared database.
CREATE TABLE IF NOT EXISTS email_outbox_capture (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  environment TEXT NOT NULL,
  recipient   TEXT NOT NULL,
  sender      TEXT NOT NULL,
  subject     TEXT NOT NULL,
  captured_at TEXT NOT NULL
);
