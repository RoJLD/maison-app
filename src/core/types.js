// The shapes the core reads (SPEC.md §4), as JSDoc types. Plan units are metres; the plan's y axis points down, its
// top is the `n` wall. Nothing runs here: the other modules import these types with `import('./types.js')`.

/**
 * @typedef {"salon" | "cuisine" | "chambre" | "bureau" | "sdb" | "entree" | "autre"} Usage
 * @typedef {"n" | "e" | "s" | "w"} Wall
 * @typedef {"faible" | "moyenne" | "forte"} Lumiere
 * @typedef {"capteur" | "estimation" | "manuel"} Source
 *
 * @typedef {{facteur: number, mesures: number, zones: number}} Calage the light's calibration on lux readings (§3.3b)
 * @typedef {{latitude: number, nord: number, hauteur?: number, longitude?: number | null, timeZone?: string,
 *   calage?: Calage | null}} Home without a longitude, solar noon is taken at 13:00 (§3.1); the time zone is the
 *   household's; `calage`, when given, scales every zone's light score
 * @typedef {{id: string, nom: string, usage: Usage, x: number, y: number, w: number, h: number,
 *   forme?: [number, number][] | null}} Room a rectangle, or a polygon (forme) whose bounding box is x, y, w, h (§3.4)
 * @typedef {{id: string, roomId: string, nom: string, x: number, y: number}} Zone
 * @typedef {"voilage" | "occultant"} Rideau
 * @typedef {{visAVis?: {distance: number, hauteur: number}, balcon?: {profondeur: number}, rideau?: Rideau}} Obstacles
 *   what stands in front of a window (§3.3): a facing building (its distance, how much higher than the window it
 *   rises), a balcony above (its depth), a curtain
 * @typedef {{id: string, roomId: string, mur: Wall, pos: number, largeur: number, obstacles?: Obstacles | null,
 *   arete?: number | null}} Window in a polygon room, `arete` names its edge and `pos` runs along it (§3.4)
 * @typedef {{id: string, t: string, jours: number, dernier: string}} Task
 * @typedef {{id: string, roomId: string, type: string, nom: string, x: number, y: number, taches: Task[],
 *   sourceId?: string | null}} Device `sourceId`: its bus address `<piece>/<appareil>` (§3.14), null off the bus
 * @typedef {{id: string, roomId: string, mur: Wall, pos: number, largeur: number, arete?: number | null,
 *   kind: "porte" | "ouverture"}} Door on its wall as a window is (§3.17)
 * @typedef {{id: string, roomId: string, nom: string, categorie: string, x: number, y: number, w: number, d: number,
 *   h: number, angle: number}} Furniture a rectangle on the floor, its centre x, y, turned by `angle` degrees (§3.17)
 * @typedef {{rooms: Room[], zones: Zone[], windows: Window[], devices: Device[], doors?: Door[],
 *   furniture?: Furniture[]}} Plan
 * @typedef {{roomId: string, date: string, type: "temp" | "humidite" | "lux" | "co2" | "bruit", valeur: number,
 *   source: Source, recordedAt?: string, zoneId?: string | null}} Reading `zoneId`: where a sensor stood (§3.16)
 */

export {};
