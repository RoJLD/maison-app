-- Maison's store, schema v1 (ADRs « architecture » and « data »; SPEC §4). Every row belongs to a household through
-- its home; a user reaches a household through a membership. Plan lengths are metres (REAL). Care, reading and
-- feeling dates are local days YYYY-MM-DD in the household's zone; the *_at columns are UTC instants.

CREATE TABLE users (
  id           TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

CREATE TABLE households (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  time_zone  TEXT NOT NULL DEFAULT 'Europe/Paris',
  created_at TEXT NOT NULL
);

CREATE TABLE members (
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role          TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'member')),
  reminder_time TEXT NOT NULL DEFAULT '08:00',
  created_at    TEXT NOT NULL,
  PRIMARY KEY (household_id, user_id)
);
CREATE INDEX members_user ON members(user_id);

CREATE TABLE homes (
  id           TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  nom          TEXT NOT NULL,
  latitude     REAL NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude    REAL CHECK (longitude BETWEEN -180 AND 180),
  nord         INTEGER NOT NULL DEFAULT 0 CHECK (nord BETWEEN 0 AND 359),
  hauteur      REAL NOT NULL DEFAULT 2.5 CHECK (hauteur BETWEEN 1.8 AND 6),
  sample       INTEGER NOT NULL DEFAULT 0 CHECK (sample IN (0, 1)),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX homes_household ON homes(household_id, created_at);

CREATE TABLE rooms (
  id      TEXT PRIMARY KEY,
  home_id TEXT NOT NULL REFERENCES homes(id) ON DELETE CASCADE,
  nom     TEXT NOT NULL,
  usage   TEXT NOT NULL CHECK (usage IN ('salon', 'cuisine', 'chambre', 'bureau', 'sdb', 'entree', 'autre')),
  x       REAL NOT NULL,
  y       REAL NOT NULL,
  w       REAL NOT NULL CHECK (w >= 1),
  h       REAL NOT NULL CHECK (h >= 1),
  forme   TEXT,                            -- a polygon, JSON [[x, y], ...]; null in v1 (rectangles)
  ord     INTEGER NOT NULL DEFAULT 0        -- the drawing order (the last drawn is on top)
);
CREATE INDEX rooms_home ON rooms(home_id, ord);

CREATE TABLE zones (
  id      TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  nom     TEXT NOT NULL,
  x       REAL NOT NULL,
  y       REAL NOT NULL,
  hauteur REAL                              -- metres above the floor, unknown when null
);
CREATE INDEX zones_room ON zones(room_id);

CREATE TABLE windows (
  id        TEXT PRIMARY KEY,
  room_id   TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  mur       TEXT NOT NULL CHECK (mur IN ('n', 'e', 's', 'w')),
  pos       REAL NOT NULL CHECK (pos BETWEEN 0 AND 1),
  largeur   REAL NOT NULL CHECK (largeur > 0),
  obstacles TEXT                            -- JSON, stored for wi-maison-light-refine, unused in v1
);
CREATE INDEX windows_room ON windows(room_id);

CREATE TABLE devices (
  id        TEXT PRIMARY KEY,
  room_id   TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  zone_id   TEXT REFERENCES zones(id) ON DELETE SET NULL,
  type      TEXT NOT NULL,
  nom       TEXT NOT NULL,
  x         REAL NOT NULL,
  y         REAL NOT NULL,
  source_id TEXT                            -- v2: its bus topic
);
CREATE INDEX devices_room ON devices(room_id);

CREATE TABLE tasks (
  id        TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  t         TEXT NOT NULL,
  jours     INTEGER NOT NULL CHECK (jours BETWEEN 1 AND 3650),
  dernier   TEXT NOT NULL,
  ord       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX tasks_device ON tasks(device_id, ord);

-- The history of « Fait ».
CREATE TABLE task_done (
  id          TEXT PRIMARY KEY,
  task_id     TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  date        TEXT NOT NULL,
  user_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX task_done_task ON task_done(task_id, date);

CREATE TABLE readings (
  id          TEXT PRIMARY KEY,
  room_id     TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  zone_id     TEXT REFERENCES zones(id) ON DELETE SET NULL,
  date        TEXT NOT NULL,
  type        TEXT NOT NULL CHECK (type IN ('temp', 'humidite', 'lux', 'co2', 'bruit')),
  valeur      REAL NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('capteur', 'estimation', 'manuel')),
  user_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX readings_room ON readings(room_id, type, date);

-- How a room feels (« Un peu froid le matin »): a sentence, dated.
CREATE TABLE feelings (
  id          TEXT PRIMARY KEY,
  room_id     TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  date        TEXT NOT NULL,
  texte       TEXT NOT NULL,
  user_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX feelings_room ON feelings(room_id, date);

CREATE TABLE guides (
  home_id   TEXT PRIMARY KEY REFERENCES homes(id) ON DELETE CASCADE,
  wifi      TEXT NOT NULL DEFAULT '',
  chauffage TEXT NOT NULL DEFAULT '',
  poubelles TEXT NOT NULL DEFAULT '',
  plantes   TEXT NOT NULL DEFAULT '',
  urgences  TEXT NOT NULL DEFAULT '',
  divers    TEXT NOT NULL DEFAULT ''
);

CREATE TABLE absences (
  home_id    TEXT PRIMARY KEY REFERENCES homes(id) ON DELETE CASCADE,
  actif      INTEGER NOT NULL CHECK (actif IN (0, 1)),
  debut      TEXT NOT NULL,
  fin        TEXT,
  updated_at TEXT NOT NULL
);
