-- Maison's scenes and automations (wi-maison-scenes, SPEC §2 #17 and #18, §3.14, §3.15, ADR « scenes and
-- automations »). An appliance's bus address `<piece>/<appareil>` goes in devices.source_id, kept since 0001 for it.
-- A scene's actions are JSON [{deviceId, etat?, niveau?, transition?}]; an automation's settings are JSON of its
-- kind's keys. No existing row changes.

CREATE TABLE scenes (
  id         TEXT PRIMARY KEY,
  home_id    TEXT NOT NULL REFERENCES homes(id) ON DELETE CASCADE,
  nom        TEXT NOT NULL,
  actions    TEXT NOT NULL DEFAULT '[]',
  absence    INTEGER CHECK (absence IS NULL OR absence IN (0, 1)),   -- 1 sets the absence, 0 ends it, null leaves it
  heure      TEXT,                          -- HH:MM local: the scene runs each day at that time
  evenement  TEXT,                          -- hub/<app>/<evenement>: the scene runs on that event of the bus
  last_run   TEXT,                          -- local day the timed scene last ran
  ord        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX scenes_home ON scenes(home_id, ord);

CREATE TABLE automations (
  id         TEXT PRIMARY KEY,
  home_id    TEXT NOT NULL REFERENCES homes(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('croissance', 'humidite', 'store', 'aeration')),
  device_id  TEXT REFERENCES devices(id) ON DELETE CASCADE,
  zone_id    TEXT REFERENCES zones(id) ON DELETE SET NULL,
  room_id    TEXT REFERENCES rooms(id) ON DELETE SET NULL,
  params     TEXT NOT NULL DEFAULT '{}',
  actif      INTEGER NOT NULL DEFAULT 1 CHECK (actif IN (0, 1)),
  etat       TEXT CHECK (etat IS NULL OR etat IN ('on', 'off')),     -- the last state decided
  pourquoi   TEXT NOT NULL DEFAULT '',      -- the last decision's reason, in French
  maj        TEXT                           -- when it was last decided (UTC instant)
);
CREATE INDEX automations_home ON automations(home_id);
