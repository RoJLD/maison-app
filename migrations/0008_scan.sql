-- Doors and furniture (wi-maison-room-scan, SPEC §2 #19, §3.17, §4, ADR « a scan imported as a plan »): what a LiDAR
-- scan brings besides the rooms and windows. A door stands on a wall as a window does (its edge in a polygon room,
-- its wall n/e/s/w in a rectangle; pos along it); a piece of furniture is a rectangle on the floor, turned by its
-- angle, with its height. A room's deletion takes both. No existing row changes.

CREATE TABLE doors (
  id       TEXT PRIMARY KEY,
  room_id  TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  mur      TEXT NOT NULL CHECK (mur IN ('n', 'e', 's', 'w')),
  arete    INTEGER CHECK (arete IS NULL OR arete >= 0),
  pos      REAL NOT NULL CHECK (pos BETWEEN 0 AND 1),
  largeur  REAL NOT NULL CHECK (largeur > 0),
  kind     TEXT NOT NULL DEFAULT 'porte' CHECK (kind IN ('porte', 'ouverture'))
);
CREATE INDEX doors_room ON doors(room_id);

CREATE TABLE furniture (
  id        TEXT PRIMARY KEY,
  room_id   TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  nom       TEXT NOT NULL,
  categorie TEXT NOT NULL DEFAULT '',        -- RoomPlan's object category (sofa, bed…), empty when unknown
  x         REAL NOT NULL,                   -- its centre on the plan (m)
  y         REAL NOT NULL,
  w         REAL NOT NULL CHECK (w > 0),     -- width and depth on the floor, height (m)
  d         REAL NOT NULL CHECK (d > 0),
  h         REAL NOT NULL DEFAULT 0 CHECK (h >= 0),
  angle     REAL NOT NULL DEFAULT 0          -- degrees, clockwise on the plan
);
CREATE INDEX furniture_room ON furniture(room_id);
