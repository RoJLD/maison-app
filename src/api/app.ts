// Maison's user API (Hono, SPEC §5.1). Who the caller is comes from `auth`; every route acts in the caller's
// household (made on first use), so another household's id answers 404. The plan's writes answer the whole plan.
import { Hono, type Context } from "hono";
import { dueTasks } from "../core/care.js";
import { zoneLight } from "../core/light.js";
import { morningLines, type Tournee } from "../core/morning.js";
import { placement } from "../core/placement.js";
import { type Household, NotFound, type Store } from "../store/store.ts";
import { type BusStatus, type Commander, NO_BUS } from "../bus/link.ts";
import { decideAll, runScene } from "../bus/automations.ts";
import type { Detected } from "../bus/sensors.ts";
import { suggestScenes } from "../core/scenes.js";
import type { Absence } from "./input.ts";
import { labelSvg, labelUrl } from "./label.ts";
import { sniffDocument, sniffImage } from "../store/blobs.ts";
import { inventoryCsv } from "../core/inventory.js";
import { aiOff, type Ai } from "../claude/claude.ts";
import { mountPhotoPlan } from "./photo-plan.ts";
import { mountOutside, NO_OUTDOOR, type OutdoorOf } from "./outside.ts";
import { mountComfort } from "./comfort.ts";
import { lightHome } from "../store/calibration.ts";
import {
  InputError,
  MAX_FILE_BYTES,
  parseChecklistLine,
  parseScanImport,
  parseNewSensor,
  parseSensorPatch,
  parseChecklistPatch,
  parseAutomationPatch,
  parseNewAutomation,
  parseNewScene,
  parseScenePatch,
  parseItemFileQuery,
  parseItemPatch,
  parseNewItem,
  parseAbsence,
  parseDevicePatch,
  parseGuide,
  parseHomePatch,
  parseNewDevice,
  parseNewRoom,
  parseNewTask,
  parseNewWindow,
  parseNewZone,
  parsePlacement,
  parseReading,
  parseRoomPatch,
  parseSettingsPatch,
  parseTaskPatch,
  parseTemplate,
  parseEdlQuery,
  parseEdlPatch,
  parseEndpoint,
  parsePushSubscription,
  MAX_PHOTO_BYTES,
  parseWindowPatch,
  parseZonePatch,
} from "./input.ts";

/** Resolves the caller's user id, or null when nobody is signed in. */
export type Auth = (c: Context) => Promise<string | null>;

export interface AppDeps {
  store: Store;
  auth: Auth;
  /** Whether a new household gets the sample flat (true; the tests turn it off). */
  samples?: boolean;
  /** Plantes' round of the day, from the bus when Maison is on it (wi-maison-bus); none otherwise. */
  tournee?: () => Promise<Tournee | null>;
  /** The origin the labels' links use (the name the phone reaches, MAISON_ORIGIN); the request's otherwise. */
  origin?: string;
  /** The user's passkeys, for the export (none in the local profile). */
  passkeysOf?: (userId: string) => Promise<{ deviceLabel: string | null; createdAt: string; lastUsedAt: string | null }[]>;
  /** Passkey mode: a user whose household the first account takes (the PC's local user, network profile). */
  adoptFrom?: string;
  /** The daily reminder: the server's VAPID public key (null when not set up) and the test send. */
  push?: PushApi;
  /** A changed absence, for the bus (wi-maison-bus); nothing otherwise. */
  onAbsence?: (a: Absence) => Promise<unknown>;
  /** The bus link's state; off without the bus. */
  busStatus?: () => BusStatus;
  /** The appliances' commands and Maison's events on the bus (wi-maison-scenes); none without the bus. */
  commander?: Commander;
  /** The Zigbee2MQTT devices heard that no sensor follows (wi-maison-sensors); none without the bus. */
  sensorsDetected?: (followed: Set<string>) => Detected[];
  /** The photo plan read by Claude (wi-maison-photo-plan): off without the host's ANTHROPIC_API_KEY. */
  ai?: Ai;
  /** The home's outdoor weather and pollen, once its household turned it on (wi-maison-presence-weather). */
  outdoor?: OutdoorOf;
  /** Whether the server reads the ARP table for presence (MAISON_PRESENCE=arp). */
  presence?: "arp" | "off";
}

const BUS_OFF: BusStatus = { enabled: false, connected: false, why: "HUB_BUS_URL is not set", tournee: null };

export interface PushApi {
  publicKey: string | null;
  test?: (userId: string, h: Household) => Promise<{ sent: number; dropped: number; failed: number }>;
}

type Env = { Variables: { userId: string; household: Household } };

async function jsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new InputError("body", "the body must be JSON");
  }
}

export function createApp({ store, auth, samples = true, tournee = async () => null, origin, passkeysOf = async () => [], adoptFrom, push = { publicKey: null }, onAbsence = async () => false, busStatus = () => BUS_OFF, commander = NO_BUS, sensorsDetected = () => [], ai = aiOff(), outdoor = NO_OUTDOOR, presence = "off" }: AppDeps): Hono<Env> {
  const app = new Hono<Env>();

  app.onError((err, c) => {
    if (err instanceof NotFound) return c.json({ error: err.message }, 404);
    if (err instanceof InputError) return c.json({ error: err.message, field: err.field }, 400);
    if (err instanceof RangeError) return c.json({ error: err.message }, 400);
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  app.get("/api/health", (c) => c.json({ ok: true }));

  app.use("/api/*", async (c, next) => {
    if (c.req.path === "/api/health") return next();
    const userId = await auth(c);
    if (!userId) return c.json({ error: "sign in first" }, 401);
    c.set("userId", userId);
    c.set("household", await store.householdFor(userId, { samples, ...(adoptFrom && { adoptFrom }) }));
    return next();
  });

  const h = (c: Context<Env>) => c.get("household");
  const id = (c: Context<Env>, name = "id") => c.req.param(name) ?? "";

  // --- the home and the plan ---

  // the home with its light calibration (§3.3b): the page's light rules read the same as the server's
  app.get("/api/home", async (c) => c.json(await lightHome(store, h(c))));
  app.patch("/api/home", async (c) => { await store.updateHome(h(c), parseHomePatch(await jsonBody(c))); return c.json(await lightHome(store, h(c))); });

  /** The plan, with each zone's light for a month (the household's current one unless ?mois=). */
  app.get("/api/plan", async (c) => {
    const plan = await store.plan(h(c)), home = await lightHome(store, h(c));
    const raw = c.req.query("mois");
    const month = raw === undefined ? Number(store.today(h(c)).slice(5, 7)) : Number(raw);
    if (!Number.isInteger(month) || month < 1 || month > 12) throw new InputError("mois", "mois must be 1 to 12");
    return c.json({ ...plan, month, light: Object.fromEntries(plan.zones.map((z) => [z.id, zoneLight(z, plan, home, month)])) });
  });

  app.post("/api/rooms", async (c) => c.json(await store.createRoom(h(c), parseNewRoom(await jsonBody(c))), 201));
  app.patch("/api/rooms/:id", async (c) => c.json(await store.updateRoom(h(c), id(c), parseRoomPatch(await jsonBody(c)))));
  app.delete("/api/rooms/:id", async (c) => c.json(await store.deleteRoom(h(c), id(c))));

  app.post("/api/zones", async (c) => c.json(await store.createZone(h(c), parseNewZone(await jsonBody(c))), 201));
  app.patch("/api/zones/:id", async (c) => c.json(await store.updateZone(h(c), id(c), parseZonePatch(await jsonBody(c)))));
  app.delete("/api/zones/:id", async (c) => c.json(await store.deleteZone(h(c), id(c))));

  app.post("/api/windows", async (c) => c.json(await store.createWindow(h(c), parseNewWindow(await jsonBody(c))), 201));
  app.patch("/api/windows/:id", async (c) => c.json(await store.updateWindow(h(c), id(c), parseWindowPatch(await jsonBody(c)))));
  app.delete("/api/windows/:id", async (c) => c.json(await store.deleteWindow(h(c), id(c))));

  app.post("/api/devices", async (c) => c.json(await store.createDevice(h(c), parseNewDevice(await jsonBody(c))), 201));
  app.patch("/api/devices/:id", async (c) => c.json(await store.updateDevice(h(c), id(c), parseDevicePatch(await jsonBody(c)))));
  app.delete("/api/devices/:id", async (c) => c.json(await store.deleteDevice(h(c), id(c))));

  // --- a LiDAR scan imported: its rooms, windows, doors and furniture (SPEC §3.17); the page parsed the file ---

  /** Whether the scan may replace the plan's rooms (false once the plan holds a zone, a window, an appliance, a photo). */
  app.get("/api/scan", async (c) => c.json({ remplacer: !(await store.planStarted(h(c))) }));
  app.post("/api/scan/import", async (c) => c.json(await store.scans.import(h(c), parseScanImport(await jsonBody(c))), 201));
  app.delete("/api/furniture/:id", async (c) => c.json(await store.scans.removeFurniture(h(c), id(c))));
  app.delete("/api/doors/:id", async (c) => c.json(await store.scans.removeDoor(h(c), id(c))));

  // --- the rooms Claude finds on a photo of a plan (SPEC §3.18): previewed as a scan, imported through the route above ---

  mountPhotoPlan(app, store, ai);

  // --- the outside world and presence (SPEC §5.9) ---

  mountOutside(app, store, { outdoor, presence });

  // --- comfort: the crossed alerts, the comfort score, the ideal bedroom (SPEC §3.20) ---

  mountComfort(app, store, outdoor);

  // --- sensors: Zigbee2MQTT devices placed in a room and a zone (SPEC §5.8) ---

  const sensorsView = async (c: Context<Env>) => {
    const capteurs = await store.sensors.list(h(c));
    return { capteurs, detectes: sensorsDetected(new Set(capteurs.map((s) => s.source))) };
  };
  /** The sensors followed, and the devices heard on the bus that none follows yet. */
  app.get("/api/sensors", async (c) => c.json(await sensorsView(c)));
  app.post("/api/sensors", async (c) => { await store.sensors.create(h(c), parseNewSensor(await jsonBody(c))); return c.json(await sensorsView(c), 201); });
  app.patch("/api/sensors/:id", async (c) => { await store.sensors.update(h(c), id(c), parseSensorPatch(await jsonBody(c))); return c.json(await sensorsView(c)); });
  app.delete("/api/sensors/:id", async (c) => { await store.sensors.remove(h(c), id(c)); return c.json(await sensorsView(c)); });

  // --- care ---

  app.get("/api/care", async (c) => {
    const today = store.today(h(c));
    return c.json(dueTasks((await store.plan(h(c))).devices, today).map((x) => ({ deviceId: x.device.id, appareil: x.device.nom, task: x.task, next: x.next, late: x.late })));
  });
  app.post("/api/devices/:id/tasks", async (c) => c.json(await store.createTask(h(c), id(c), parseNewTask(await jsonBody(c), store.today(h(c)))), 201));
  app.patch("/api/devices/:id/tasks/:taskId", async (c) => c.json(await store.updateTask(h(c), id(c), id(c, "taskId"), parseTaskPatch(await jsonBody(c)))));
  app.delete("/api/devices/:id/tasks/:taskId", async (c) => c.json(await store.deleteTask(h(c), id(c), id(c, "taskId"))));
  app.post("/api/tasks/:id/done", async (c) => c.json(await store.taskDone(h(c), c.get("userId"), id(c))));
  app.get("/api/tasks/:id/history", async (c) => c.json(await store.history(h(c), id(c))));

  /** The appliance's QR label, an SVG encoding <origin>/a/<id>. */
  app.get("/api/devices/:id/label.svg", async (c) => {
    const d = (await store.plan(h(c))).devices.find((x) => x.id === id(c));
    if (!d) return c.json({ error: "no such device" }, 404);
    const url = labelUrl(origin ?? new URL(c.req.url).origin, d.id);
    return c.body(labelSvg(url), 200, { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "no-store" });
  });

  // --- readings and feelings ---

  app.get("/api/readings", async (c) => c.json(await store.readings(h(c), c.req.query("room"))));
  app.post("/api/readings", async (c) => c.json(await store.addReading(h(c), c.get("userId"), parseReading(await jsonBody(c), store.today(h(c)))), 201));

  // --- the move-in record: the photo is the request's body, already resized by the page ---

  app.get("/api/edl", async (c) => c.json(await store.edl(h(c))));
  app.post("/api/edl", async (c) => {
    const q = parseEdlQuery(c.req.query(), store.today(h(c)));
    const len = Number(c.req.header("content-length") ?? NaN);
    if (Number.isFinite(len) && len > MAX_PHOTO_BYTES) throw new InputError("body", `the photo must weigh ${MAX_PHOTO_BYTES / 1e6} MB at most`);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_PHOTO_BYTES) throw new InputError("body", `the photo must weigh 1 byte to ${MAX_PHOTO_BYTES / 1e6} MB`);
    const mime = sniffImage(bytes);
    if (!mime) throw new InputError("body", "the photo must be a JPEG, PNG or WebP image");
    return c.json(await store.addEdl(h(c), c.get("userId"), { ...q, mime }, bytes), 201);
  });
  app.patch("/api/edl/:id", async (c) => c.json(await store.patchEdl(h(c), id(c), parseEdlPatch(await jsonBody(c)))));
  app.delete("/api/edl/:id", async (c) => c.json(await store.deleteEdl(h(c), id(c))));
  app.get("/api/edl/:id/photo", async (c) => {
    const p = await store.edlPhoto(h(c), id(c));
    if (!p) return c.json({ error: "no such photo" }, 404);
    // the type the bytes were checked to be; never sniffed again by the browser (nosniff), kept a day
    return c.body(p.bytes as unknown as ArrayBuffer, 200, { "content-type": p.mime, "cache-control": "private, max-age=86400" });
  });

  // --- the inventory: objects, where they are kept, their files (an invoice, a manual: the request's body) ---

  app.get("/api/inventory", async (c) => c.json(await store.inventory(h(c))));
  /** The insurance's list, as CSV (SPEC §3.12). */
  app.get("/api/inventory.csv", async (c) => {
    const plan = await store.plan(h(c));
    c.header("Content-Disposition", `attachment; filename="inventaire-${store.today(h(c))}.csv"`);
    return c.body(inventoryCsv(await store.inventory(h(c)), plan.rooms, plan.zones), 200, { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store" });
  });
  app.post("/api/inventory", async (c) => c.json(await store.createItem(h(c), parseNewItem(await jsonBody(c))), 201));
  app.patch("/api/inventory/:id", async (c) => c.json(await store.updateItem(h(c), id(c), parseItemPatch(await jsonBody(c)))));
  app.delete("/api/inventory/:id", async (c) => c.json(await store.deleteItem(h(c), id(c))));
  app.post("/api/inventory/:id/files", async (c) => {
    const q = parseItemFileQuery(c.req.query());
    const len = Number(c.req.header("content-length") ?? NaN);
    if (Number.isFinite(len) && len > MAX_FILE_BYTES) throw new InputError("body", `the file must weigh ${MAX_FILE_BYTES / 1e6} MB at most`);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_FILE_BYTES) throw new InputError("body", `the file must weigh 1 byte to ${MAX_FILE_BYTES / 1e6} MB`);
    const mime = sniffDocument(bytes);
    if (!mime) throw new InputError("body", "the file must be a PDF, or a JPEG, PNG or WebP image");
    return c.json(await store.addItemFile(h(c), id(c), { ...q, mime }, bytes), 201);
  });
  app.get("/api/inventory/files/:id", async (c) => {
    const f = await store.itemFile(h(c), id(c));
    if (!f) return c.json({ error: "no such file" }, 404);
    // opened in the browser (a PDF in its viewer), named as it was chosen; its type is the one the bytes were checked to be
    const name = f.nom || `${f.kind}.${f.mime === "application/pdf" ? "pdf" : f.mime.slice(6)}`;
    return c.body(f.bytes as unknown as ArrayBuffer, 200, {
      "content-type": f.mime,
      "content-disposition": `inline; filename="${name.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "private, max-age=86400",
    });
  });
  app.delete("/api/inventory/files/:id", async (c) => c.json(await store.deleteItemFile(h(c), id(c))));

  // --- scenes and automations: commands on the hub's bus (SPEC §5.7) ---

  const rules = { store, bus: commander, onAbsence };
  app.get("/api/scenes", async (c) => c.json(await store.rules.scenes(h(c))));
  /** The scenes the plan suggests from its appliances (concentration, nuit, absence, réveil). */
  app.get("/api/scenes/suggestions", async (c) => c.json(suggestScenes(await store.plan(h(c)))));
  app.post("/api/scenes", async (c) => c.json(await store.rules.createScene(h(c), parseNewScene(await jsonBody(c))), 201));
  app.patch("/api/scenes/:id", async (c) => c.json(await store.rules.updateScene(h(c), id(c), parseScenePatch(await jsonBody(c)))));
  app.delete("/api/scenes/:id", async (c) => c.json(await store.rules.deleteScene(h(c), id(c))));
  /** Runs a scene now: what went out, which appliances have no address, the absence it set. */
  app.post("/api/scenes/:id/run", async (c) => c.json(await runScene(rules, h(c), await store.rules.scene(h(c), id(c)))));

  app.get("/api/automations", async (c) => c.json(await store.rules.automations(h(c))));
  app.post("/api/automations", async (c) => c.json(await store.rules.createAutomation(h(c), parseNewAutomation(await jsonBody(c))), 201));
  app.patch("/api/automations/:id", async (c) => c.json(await store.rules.updateAutomation(h(c), id(c), parseAutomationPatch(await jsonBody(c)))));
  app.delete("/api/automations/:id", async (c) => c.json(await store.rules.deleteAutomation(h(c), id(c))));
  /** Decides the household's automations now (as the job does every 5 minutes), and answers them with their reasons. */
  app.post("/api/automations/check", async (c) => {
    await decideAll(rules, h(c));
    return c.json(await store.rules.automations(h(c)));
  });

  // --- the seasonal check-lists ---

  app.get("/api/checklist", async (c) => c.json(await store.checklists.list(h(c))));
  app.post("/api/checklist", async (c) => c.json(await store.checklists.add(h(c), parseChecklistLine(await jsonBody(c))), 201));
  app.patch("/api/checklist/:id", async (c) => c.json(await store.checklists.update(h(c), id(c), parseChecklistPatch(await jsonBody(c)))));
  app.delete("/api/checklist/:id", async (c) => c.json(await store.checklists.remove(h(c), id(c))));
  app.post("/api/checklist/:id/done", async (c) => c.json(await store.checklists.done(h(c), id(c), true)));
  app.delete("/api/checklist/:id/done", async (c) => c.json(await store.checklists.done(h(c), id(c), false)));

  // --- the guide, the absence, the morning card, placement ---

  app.get("/api/guide", async (c) => c.json(await store.guide(h(c))));
  app.put("/api/guide", async (c) => c.json(await store.putGuide(h(c), parseGuide(await jsonBody(c)))));

  app.get("/api/absence", async (c) => c.json(await store.absence(h(c))));
  app.put("/api/absence", async (c) => {
    const next = parseAbsence(await jsonBody(c));
    const before = await store.absence(h(c));
    const saved = await store.putAbsence(h(c), next);
    // a change goes on the bus (hub/maison/absence); never awaited: with the broker away the client keeps it until it is back
    if (saved.actif !== before.actif || saved.debut !== before.debut || saved.fin !== before.fin) {
      onAbsence(saved).catch((e: unknown) => console.warn(`maison bus: absence not published (${e instanceof Error ? e.message : String(e)})`));
    }
    return c.json(saved);
  });

  /** The bus link's state, for the page (« Absence »): off and why, connected, the day of Plantes' last round. */
  app.get("/api/bus", (c) => c.json(busStatus()));

  app.get("/api/morning", async (c) => {
    const plan = await store.plan(h(c)), home = await lightHome(store, h(c)), { readings } = await store.readings(h(c));
    const dehors = (await store.outside.weatherOn(h(c))) ? (await outdoor(h(c))).dehors : null;
    return c.json(morningLines({ plan, home: { ...home, timeZone: h(c).timeZone }, readings, today: store.today(h(c)), tournee: await tournee(), dehors, now: store.instant() }));
  });

  app.get("/api/placement", async (c) => {
    const q = parsePlacement(c.req.query());
    const plan = await store.plan(h(c)), home = await lightHome(store, h(c)), { readings } = await store.readings(h(c));
    const month = q.month ?? Number(store.today(h(c)).slice(5, 7));
    const r = placement(plan, home, readings, q, month);
    return c.json({
      month,
      fits: r.fits.map((f) => ({ zoneId: f.zone.id, nom: f.zone.nom, lumiere: f.cat, heuresSoleil: f.hours, fit: f.fit, source: "estimation" })),
      aside: r.aside.map((a) => ({ zoneId: a.zone.id, nom: a.zone.nom, reason: a.reason })),
    });
  });

  // --- the sample, the settings, the account's data ---

  app.post("/api/sample/clear", async (c) => c.json(await store.clearSample(h(c))));
  app.post("/api/plan/template", async (c) => c.json(await store.applyTemplate(h(c), parseTemplate(await jsonBody(c)))));

  app.get("/api/settings", async (c) => c.json(await store.settings(h(c))));
  app.patch("/api/settings", async (c) => c.json(await store.updateSettings(h(c), c.get("userId"), parseSettingsPatch(await jsonBody(c)))));

  // --- the daily reminder: this server's push key, the caller's devices, a test ---

  const devices = async (c: Context<Env>) => ({ publicKey: push.publicKey, devices: await store.pushDevices(c.get("userId")) });
  app.get("/api/push", async (c) => c.json(await devices(c)));
  app.post("/api/push", async (c) => {
    if (!push.publicKey) return c.json({ error: "the reminders are not set up on this server (VAPID keys)" }, 503);
    await store.addPush(c.get("userId"), parsePushSubscription(await jsonBody(c)));
    return c.json(await devices(c), 201);
  });
  app.delete("/api/push", async (c) => {
    await store.removePush(c.get("userId"), parseEndpoint(await jsonBody(c)));
    return c.json(await devices(c));
  });
  app.post("/api/push/test", async (c) => {
    if (!push.test) return c.json({ error: "the reminders are not set up on this server (VAPID keys)" }, 503);
    const r = await push.test(c.get("userId"), h(c));
    return c.json({ sent: r.sent, dropped: r.dropped, failed: r.failed, ...(await devices(c)) });
  });

  app.get("/api/account/export", async (c) => {
    const userId = c.get("userId");
    c.header("Content-Disposition", 'attachment; filename="maison-export.json"');
    return c.json({
      format: "maison-export/1",
      exportedAt: new Date().toISOString(),
      user: { id: userId, displayName: await store.displayName(userId) },
      // the passkeys without their keys: when and on what device, never the key itself
      passkeys: (await passkeysOf(userId)).map((p) => ({ deviceLabel: p.deviceLabel, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt })),
      household: { id: h(c).id, name: h(c).name, timeZone: h(c).timeZone },
      settings: await store.settings(h(c)),
      // the devices that receive the reminder, without their endpoints or keys
      pushDevices: await store.pushDevices(userId),
      ...(await store.exportData(h(c))),
    });
  });

  return app;
}

/** The last routes: an unknown /api/ path answers 404 as JSON. */
export function apiNotFound(app: Hono): void {
  app.all("/api/*", (c) => c.json({ error: "no such route" }, 404));
}
