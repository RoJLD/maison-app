-- Maison's move-in record (« État des lieux », SPEC §2 #8, §4): one row per photo, the photo itself a file of the
-- blob store (never in the database), named by blob_key. A room's deletion takes its rows; the store removes the files.

CREATE TABLE edl_photos (
  id          TEXT PRIMARY KEY,
  room_id     TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  date        TEXT NOT NULL,                 -- local day
  phase       TEXT NOT NULL CHECK (phase IN ('entree', 'sortie')),
  blob_key    TEXT NOT NULL UNIQUE,
  mime        TEXT NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp')),
  bytes       INTEGER NOT NULL,
  width       INTEGER NOT NULL CHECK (width BETWEEN 1 AND 8000),
  height      INTEGER NOT NULL CHECK (height BETWEEN 1 AND 8000),
  note        TEXT NOT NULL DEFAULT '',
  user_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX edl_photos_room ON edl_photos(room_id, phase, date);
