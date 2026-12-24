-- Maison's inventory and seasonal check-lists (wi-maison-inventory, SPEC §2 #15 and #16, §4). An object belongs to the
-- home; its room and zone are where it is kept, set to null when that room or zone goes (the object stays, its place
-- unknown). Its files (an invoice, a manual, a photo for the insurance) are files of the blob store, never in the
-- database, named by blob_key, as the move-in photos are. No existing row changes.

CREATE TABLE inventory_items (
  id          TEXT PRIMARY KEY,
  home_id     TEXT NOT NULL REFERENCES homes(id) ON DELETE CASCADE,
  nom         TEXT NOT NULL,
  categorie   TEXT NOT NULL DEFAULT 'autre',
  room_id     TEXT REFERENCES rooms(id) ON DELETE SET NULL,
  zone_id     TEXT REFERENCES zones(id) ON DELETE SET NULL,
  rangement   TEXT NOT NULL DEFAULT '',     -- where in the room: « placard de l'entrée, étagère du haut »
  quantite    INTEGER NOT NULL DEFAULT 1 CHECK (quantite BETWEEN 0 AND 100000),
  valeur      REAL CHECK (valeur IS NULL OR valeur >= 0),   -- euros, one unit's value
  achat       TEXT,                         -- local day of purchase
  garantie    TEXT,                         -- local day the warranty ends
  marque      TEXT NOT NULL DEFAULT '',
  note        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX inventory_items_home ON inventory_items(home_id, nom);

CREATE TABLE inventory_files (
  id          TEXT PRIMARY KEY,
  item_id     TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('facture', 'notice', 'photo')),
  nom         TEXT NOT NULL DEFAULT '',     -- the file's name as it was chosen, shown and offered back
  blob_key    TEXT NOT NULL UNIQUE,
  mime        TEXT NOT NULL CHECK (mime IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  bytes       INTEGER NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX inventory_files_item ON inventory_files(item_id);

-- The seasonal check-lists: a line belongs to a season (the meteorological ones) and is done for the season when its
-- last day done falls in the season's current span (src/core/seasons.js).
CREATE TABLE checklist (
  id       TEXT PRIMARY KEY,
  home_id  TEXT NOT NULL REFERENCES homes(id) ON DELETE CASCADE,
  saison   TEXT NOT NULL CHECK (saison IN ('printemps', 'ete', 'automne', 'hiver')),
  texte    TEXT NOT NULL,
  dernier  TEXT,                            -- local day last done
  ord      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX checklist_home ON checklist(home_id, saison, ord);

-- The default lines for the homes that already exist (a new home gets them from the store, DEFAULT_CHECKLIST).
INSERT INTO checklist (id, home_id, saison, texte, ord)
SELECT lower(hex(randomblob(16))), h.id, d.saison, d.texte, d.ord FROM homes h CROSS JOIN (
  SELECT 'automne' AS saison, 'Purger les radiateurs' AS texte, 0 AS ord
  UNION ALL SELECT 'automne', 'Faire réviser la chaudière', 1
  UNION ALL SELECT 'automne', 'Vérifier les joints des fenêtres', 2
  UNION ALL SELECT 'hiver', 'Tester les détecteurs de fumée', 0
  UNION ALL SELECT 'hiver', 'Aérer chaque jour contre la condensation', 1
  UNION ALL SELECT 'printemps', 'Vérifier les stores avant l’été', 0
  UNION ALL SELECT 'printemps', 'Nettoyer les grilles de la VMC', 1
  UNION ALL SELECT 'ete', 'Dégivrer le congélateur', 0
  UNION ALL SELECT 'ete', 'Nettoyer les moustiquaires', 1
) d;
