-- Maison's daily reminder (wi-maison-reminders, SPEC §5.6): each device's Web Push subscription, and the day each
-- member's reminder was last handled, so one goes out a day whatever the job's rhythm. An endpoint belongs to one
-- user: a device that subscribes again, or under another account, takes its row over.

CREATE TABLE push_subscriptions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint     TEXT NOT NULL UNIQUE,      -- the push service's URL (a known service, checked on input)
  p256dh       TEXT NOT NULL,             -- the device's public key, base64url
  auth         TEXT NOT NULL,             -- the device's secret, base64url
  device_label TEXT,
  created_at   TEXT NOT NULL,
  last_sent_at TEXT
);
CREATE INDEX push_subscriptions_user ON push_subscriptions(user_id);

ALTER TABLE members ADD COLUMN last_reminded TEXT;   -- a local day YYYY-MM-DD
