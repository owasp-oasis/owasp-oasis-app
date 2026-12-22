-- Optional signup preferences are not authorization or stewardship assignments.
CREATE TABLE IF NOT EXISTS registration_interests (
  registration_id INTEGER PRIMARY KEY REFERENCES registrations(id) ON DELETE CASCADE,
  preferences_json TEXT NOT NULL CHECK(json_valid(preferences_json))
);
