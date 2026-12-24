// Small plans for the tests: invented rooms, ids from a counter.
import type { Device, Home, Plan, Room, Window, Zone } from "../src/core/types.js";

export const PARIS: Home = { latitude: 48.85, nord: 0 };

export function ids() {
  let n = 0;
  return () => `id${++n}`;
}

export function room(id: string, x: number, y: number, w: number, h: number, nom = id): Room {
  return { id, nom, usage: "salon", x, y, w, h };
}

export function win(id: string, roomId: string, mur: Window["mur"], pos: number, largeur: number): Window {
  return { id, roomId, mur, pos, largeur };
}

export function zone(id: string, roomId: string, x: number, y: number, nom = id): Zone {
  return { id, roomId, nom, x, y };
}

export function device(id: string, roomId: string, nom: string, taches: Device["taches"] = []): Device {
  return { id, roomId, type: "autre", nom, x: 0, y: 0, taches };
}

export function plan(p: Partial<Plan>): Plan {
  return { rooms: [], zones: [], windows: [], devices: [], ...p };
}
