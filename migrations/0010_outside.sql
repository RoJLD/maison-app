-- The outside world and presence (wi-maison-presence-weather, SPEC §2 #22, §3.19, §5.9, ADR « the outside world and
-- presence »): whether the home asks Open-Meteo for its weather and pollen (off until its household turns it on: the
-- position rounded to 0.1° then leaves the hub), and the household's phones, followed by their wifi address on the
-- hub's ARP table. No existing row changes.

ALTER TABLE homes ADD COLUMN meteo INTEGER NOT NULL DEFAULT 0;

CREATE TABLE phones (
  id          TEXT PRIMARY KEY,
  home_id     TEXT NOT NULL REFERENCES homes(id) ON DELETE CASCADE,
  nom         TEXT NOT NULL,
  mac         TEXT NOT NULL,                 -- lowercase, colons (the phone's wifi address on this network)
  present     INTEGER NOT NULL DEFAULT 0,
  seen_at     TEXT,                          -- UTC instant it was last seen on the ARP table
  UNIQUE (home_id, mac)
);
CREATE INDEX phones_mac ON phones(mac);
