-- Maison's sensors (wi-maison-sensors, SPEC §2 #20, §3.16, §5.8, ADR « sensors through Zigbee2MQTT »): a Zigbee2MQTT
-- device followed by its friendly name, placed in a room and, when it measures a corner, a zone. Moving it to another
-- zone keeps its past readings where they were taken. Its readings go to the readings table, source « capteur », with
-- their zone. No existing row changes.

CREATE TABLE sensors (
  id         TEXT PRIMARY KEY,
  home_id    TEXT NOT NULL REFERENCES homes(id) ON DELETE CASCADE,
  source     TEXT NOT NULL,                 -- the Zigbee2MQTT friendly name (its topic zigbee2mqtt/<source>)
  nom        TEXT NOT NULL,
  room_id    TEXT REFERENCES rooms(id) ON DELETE SET NULL,
  zone_id    TEXT REFERENCES zones(id) ON DELETE SET NULL,
  last_seen  TEXT,                          -- UTC instant of its last message
  UNIQUE (home_id, source)
);
CREATE INDEX sensors_source ON sensors(source);
CREATE INDEX readings_zone ON readings(zone_id, type, date);
