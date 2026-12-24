-- Polygon rooms (wi-maison-polygons, SPEC §3.4, ADR « polygon rooms »): rooms.forme, kept since 0001, holds a room's
-- vertices as JSON [[x, y], ...]; a window of a polygon room names its edge here (edge i runs from vertex i to
-- vertex i + 1) and its pos runs along that edge. Null for a rectangle room's window, whose mur names the wall as in
-- v1. No existing row changes.

ALTER TABLE windows ADD COLUMN arete INTEGER CHECK (arete IS NULL OR arete >= 0);
