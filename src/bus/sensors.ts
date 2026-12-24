// The sensors on the hub's bus (SPEC §5.8): Zigbee2MQTT's state messages, read on zigbee2mqtt/<name>, become readings
// of the sensor that follows that name (source « capteur », where it stands now) and measurements republished on
// maison/<piece>/<zone>/<mesure> in the contract's envelope. A device nobody follows yet is listed as detected, so
// the page can place it. Values are kept every 15 minutes or on a real change (src/core/sensors.js).
import { isDeviceName, mesureTopic, worthKeeping, z2mValues, type SensorValue } from "../core/sensors.js";
import type { Store } from "../store/store.ts";
import type { BusLink } from "./link.ts";

export interface Detected {
  source: string;
  /** the reading types its last message carried */
  mesures: string[];
  /** when it was last heard (UTC instant) */
  vu: string;
}

/** How many unknown devices the list keeps (the most recent). */
export const MAX_DETECTED = 40;

export class SensorIngest {
  private readonly last = new Map<string, { valeur: number; at: number }>();
  private readonly seen = new Map<string, Detected>();

  constructor(
    private readonly store: Store,
    private readonly bus: Pick<BusLink, "mesure">,
    private readonly now: () => Date = () => store.instant(),
  ) {}

  /** The devices heard that no sensor follows, the latest first. */
  detected(followed: Set<string> = new Set()): Detected[] {
    return [...this.seen.values()].filter((d) => !followed.has(d.source)).sort((a, b) => (a.vu < b.vu ? 1 : -1));
  }

  /** A Zigbee2MQTT state message: the readings it gives, kept and republished; answers how many were kept. */
  async message(name: string, payload: unknown): Promise<number> {
    if (!isDeviceName(name)) return 0;
    const values = z2mValues(payload), at = this.now();
    const found = await this.store.sensors.bySource(name);
    if (!found.length) {
      if (values.length) {
        this.seen.delete(name);
        this.seen.set(name, { source: name, mesures: values.map((v) => v.type), vu: at.toISOString() });
        while (this.seen.size > MAX_DETECTED) this.seen.delete(this.seen.keys().next().value!);
      }
      return 0;
    }
    let kept = 0;
    for (const { household, sensor } of found) {
      const keep: SensorValue[] = values.filter((v) => worthKeeping(this.last.get(`${sensor.id}:${v.type}`), v.type, v.valeur, at.getTime()));
      kept += await this.store.sensors.record(household, sensor, keep, at);
      if (!sensor.roomId) continue;
      const plan = await this.store.plan(household);
      const room = plan.rooms.find((r) => r.id === sensor.roomId), zone = plan.zones.find((z) => z.id === sensor.zoneId);
      for (const v of keep) {
        this.last.set(`${sensor.id}:${v.type}`, { valeur: v.valeur, at: at.getTime() });
        if (room) await this.bus.mesure(mesureTopic(room, zone, v.type), v.type, { valeur: v.valeur, unite: v.unite, source: "capteur" }).catch(() => false);
      }
    }
    return kept;
  }
}
