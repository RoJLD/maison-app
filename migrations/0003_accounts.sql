-- Maison's accounts, schema v1 continued (Radar's and Plantes', ADR « architecture »): passkeys, sessions and the pending WebAuthn
-- challenges. A session's token is never stored, only its SHA-256; a challenge lives a few minutes and is used once.

CREATE TABLE credentials (
  id           TEXT PRIMARY KEY,          -- the credential id, base64url
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key   TEXT NOT NULL,             -- COSE public key, base64url
  counter      INTEGER NOT NULL DEFAULT 0,
  transports   TEXT NOT NULL DEFAULT '[]',
  device_label TEXT,
  created_at   TEXT NOT NULL,
  last_used_at TEXT
);
CREATE INDEX credentials_user ON credentials(user_id);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE auth_challenges (
  id           TEXT PRIMARY KEY,          -- the value of the short-lived challenge cookie
  challenge    TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('register', 'login')),
  user_id      TEXT,                      -- register: the account the passkey goes to (new or signed in)
  display_name TEXT,                      -- register of a new account: its name
  expires_at   TEXT NOT NULL
);
