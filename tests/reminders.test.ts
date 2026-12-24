import { describe, expect, it } from "vitest";
import { createMaison } from "../src/api/maison.ts";
import { reminderDue, reminderMessage, timeIn } from "../src/core/reminder.js";
import type { Plan } from "../src/core/types.js";
import { runReminders, sendTest, startReminders } from "../src/push/reminders.ts";
import { newVapidKeys, vapidFrom } from "../src/push/webpush.ts";
import { remindersFrom, vapidFromEnv } from "../src/node/server.ts";
import { sqliteDb } from "@hub/web-kit/store/sqlite";
import { Store } from "../src/store/store.ts";
import { reminderHtml } from "../web/view.js";
import { ALICE, BOB, counter, memoryDb, NOW, testApp, TODAY } from "./app-helpers.ts";
import { fakePush, subscription } from "./push-helpers.ts";

const KEYS = newVapidKeys();
const VAPID = vapidFrom(KEYS.publicKey, KEYS.privateKey, "https://maison.example");
const FCM = "https://fcm.googleapis.com/fcm/send/device-one";
const APPLE = "https://web.push.apple.com/device-two";

/** 07:05 and 06:00 UTC: 08:05 in Paris in winter, 08:00 in summer. */
describe("the reminder's rule", () => {
  it("reads the local time in the household's zone", () => {
    expect(timeIn("Europe/Paris", new Date("2026-12-07T07:05:00Z"))).toBe("08:05");
    expect(timeIn("Europe/Paris", new Date("2026-07-01T06:00:00Z"))).toBe("08:00");
    expect(timeIn("America/New_York", new Date("2026-12-07T04:30:00Z"))).toBe("23:30");
  });

  it("is due once the hour has come, once a day", () => {
    expect(reminderDue({ reminderTime: "08:00", lastReminded: null, today: TODAY, time: "07:59" })).toBe(false);
    expect(reminderDue({ reminderTime: "08:00", lastReminded: null, today: TODAY, time: "08:00" })).toBe(true);
    expect(reminderDue({ reminderTime: "08:00", lastReminded: "2026-12-06", today: TODAY, time: "21:40" })).toBe(true);
    expect(reminderDue({ reminderTime: "08:00", lastReminded: TODAY, today: TODAY, time: "08:15" })).toBe(false);
  });

  it("says the first task due and how many more, then the plants; nothing when there is nothing", () => {
    const due = (n: number) => Array.from({ length: n }, (_, i) => ({ task: { t: `Tâche ${i + 1}` }, device: { nom: `Appareil ${i + 1}` } }));
    expect(reminderMessage({ due: [], plantes: 0 })).toBeNull();
    expect(reminderMessage({ due: due(1), plantes: 0 })).toEqual({ title: "Maison", body: "Tâche 1 (Appareil 1)", url: "/#entretien", tag: "maison-rappel" });
    expect(reminderMessage({ due: due(3), plantes: 2 })!.body).toBe("Tâche 1 (Appareil 1) et 2 autres tâches · 2 plantes à vérifier");
    expect(reminderMessage({ due: due(2), plantes: 0 })!.body).toBe("Tâche 1 (Appareil 1) et 1 autre tâche");
    expect(reminderMessage({ due: [], plantes: 1 })).toMatchObject({ body: "1 plante à vérifier", url: "/" });
  });
});

/** A store with Alice's household: a kitchen hood whose filter is due, a kettle due in a month; Bob with nothing due. */
async function household() {
  const t = await testApp({ push: { publicKey: VAPID.publicKey } });
  const plan = (await t.json<Plan>("POST", "/api/rooms", ALICE, { nom: "Cuisine", usage: "cuisine", x: 0, y: 0, w: 3, h: 3 })).body;
  const hood = (await t.json<Plan>("POST", "/api/devices", ALICE, { roomId: plan.rooms[0]!.id, type: "hotte", nom: "Hotte", x: 1, y: 1 })).body.devices[0]!;
  await t.json("PATCH", `/api/devices/${hood.id}/tasks/${hood.taches[0]!.id}`, ALICE, { dernier: "2026-09-01" });
  await t.json("POST", `/api/devices/${hood.id}/tasks`, ALICE, { t: "Détartrer la bouilloire", jours: 30, dernier: TODAY });
  await t.json("GET", "/api/plan", BOB);
  return t;
}

/** 07:10 UTC: 08:10 in Paris, past the 08:00 default; the next day at the same time. */
const AT = new Date("2026-12-07T07:10:00Z");
const NEXT_DAY = new Date("2026-12-08T07:10:00Z");

describe("the reminder's job", () => {
  it("sends today's message once to each of the member's devices, then again the next day", async () => {
    const { store, json } = await household();
    await json("POST", "/api/push", ALICE, subscription(FCM));
    await json("POST", "/api/push", ALICE, subscription(APPLE, "iPhone / iPad"));
    const push = fakePush();
    expect(await runReminders({ store, vapid: VAPID, fetch: push.fetch, now: () => AT })).toEqual({ members: 1, sent: 2, dropped: 0, failed: 0 });
    expect(push.calls.map((c) => c.url)).toEqual([FCM, APPLE]);
    expect(push.calls[0]!.message).toEqual({ title: "Maison", body: "Nettoyer ou changer le filtre (Hotte)", url: "/#entretien", tag: "maison-rappel" });
    expect((await runReminders({ store, vapid: VAPID, fetch: push.fetch, now: () => new Date("2026-12-07T19:00:00Z") })).sent).toBe(0);
    expect((await runReminders({ store, vapid: VAPID, fetch: push.fetch, now: () => NEXT_DAY })).sent).toBe(2);
    const devices = (await json<{ devices: { lastSentAt: string | null }[] }>("GET", "/api/push")).body.devices;
    expect(devices.every((d) => d.lastSentAt !== null)).toBe(true);
  });

  it("waits for the member's hour in their household's zone", async () => {
    const { store, json } = await household();
    await json("POST", "/api/push", ALICE, subscription(FCM));
    await json("PATCH", "/api/settings", ALICE, { reminderTime: "12:00" });
    const push = fakePush();
    expect((await runReminders({ store, vapid: VAPID, fetch: push.fetch, now: () => NOW })).members).toBe(0); // 11:00 in Paris
    expect((await runReminders({ store, vapid: VAPID, fetch: push.fetch, now: () => new Date("2026-12-07T11:00:00Z") })).sent).toBe(1);
  });

  it("sends nothing when there is nothing to do, and counts the day as handled", async () => {
    const { store, json } = await household();
    await json("POST", "/api/push", BOB, subscription(FCM));
    const push = fakePush();
    expect(await runReminders({ store, vapid: VAPID, fetch: push.fetch, now: () => AT })).toEqual({ members: 1, sent: 0, dropped: 0, failed: 0 });
    expect(push.calls).toEqual([]);
  });

  it("adds Plantes' round of the day, and ignores an older one", async () => {
    const { store, json } = await household();
    await json("POST", "/api/push", BOB, subscription(FCM));
    const push = fakePush();
    await runReminders({ store, vapid: VAPID, fetch: push.fetch, now: () => AT, tournee: async () => ({ date: "2026-12-06", aVerifier: 3 }) });
    expect(push.calls).toEqual([]);
    await runReminders({ store, vapid: VAPID, fetch: push.fetch, now: () => NEXT_DAY, tournee: async () => ({ date: "2026-12-08", aVerifier: 3 }) });
    expect(push.calls[0]!.message).toMatchObject({ body: "3 plantes à vérifier", url: "/" });
  });

  it("forgets a device whose push service answers 410, and retries the next pass when the service fails", async () => {
    const { store, json } = await household();
    await json("POST", "/api/push", ALICE, subscription(FCM));
    await json("POST", "/api/push", ALICE, subscription(APPLE));
    const gone = fakePush({ [FCM]: 410, [APPLE]: 503 });
    expect(await runReminders({ store, vapid: VAPID, fetch: gone.fetch, now: () => AT })).toEqual({ members: 0, sent: 0, dropped: 1, failed: 1 });
    expect((await json<{ devices: unknown[] }>("GET", "/api/push")).body.devices).toHaveLength(1);
    const down = fakePush({ [APPLE]: "throw" });
    expect((await runReminders({ store, vapid: VAPID, fetch: down.fetch, now: () => AT })).failed).toBe(1);
    const back = fakePush();
    expect(await runReminders({ store, vapid: VAPID, fetch: back.fetch, now: () => AT })).toEqual({ members: 1, sent: 1, dropped: 0, failed: 0 });
  });

  it("sends a test now, whatever the hour", async () => {
    const { store, json } = await household();
    await json("POST", "/api/push", ALICE, subscription(FCM));
    const push = fakePush();
    const h = (await store.householdOf(ALICE))!;
    expect((await sendTest({ store, vapid: VAPID, fetch: push.fetch }, ALICE, h)).sent).toBe(1);
    expect(push.calls[0]!.message).toMatchObject({ tag: "maison-essai", url: "/#compte" });
    expect(push.calls[0]!.message.body).toContain("vers 08:00");
  });

  it("runs a pass at once, then on its rhythm, never two at once", async () => {
    const { store, json } = await household();
    await json("POST", "/api/push", ALICE, subscription(FCM));
    const push = fakePush();
    const stop = startReminders({ store, vapid: VAPID, fetch: push.fetch, now: () => AT }, 20);
    await new Promise((r) => setTimeout(r, 80));
    stop();
    expect(push.calls).toHaveLength(1);
  });
});

describe("the reminder's API", () => {
  it("gives the server's key and the caller's devices; refuses an endpoint off the push services or bad keys", async () => {
    const { json } = await household();
    expect((await json("GET", "/api/push")).body).toEqual({ publicKey: VAPID.publicKey, devices: [] });
    const r = await json<{ devices: { deviceLabel: string }[] }>("POST", "/api/push", ALICE, subscription(FCM, "Android"));
    expect(r.status).toBe(201);
    expect(r.body.devices).toEqual([{ id: expect.any(String), deviceLabel: "Android", createdAt: NOW.toISOString(), lastSentAt: null }]);
    expect((await json("POST", "/api/push", ALICE, subscription("https://evil.example/x"))).body).toMatchObject({ field: "endpoint" });
    expect((await json("POST", "/api/push", ALICE, { ...subscription(APPLE), keys: { p256dh: "AAAA", auth: "AAAA" } })).body).toMatchObject({ field: "keys" });
  });

  it("keeps one row per device: subscribing again, or under another account, takes it over", async () => {
    const { json } = await household();
    await json("POST", "/api/push", ALICE, subscription(FCM));
    await json("POST", "/api/push", ALICE, subscription(FCM, "PC Windows"));
    expect((await json<{ devices: { deviceLabel: string }[] }>("GET", "/api/push")).body.devices.map((d) => d.deviceLabel)).toEqual(["PC Windows"]);
    await json("POST", "/api/push", BOB, subscription(FCM));
    expect((await json<{ devices: unknown[] }>("GET", "/api/push")).body.devices).toEqual([]);
    expect((await json<{ devices: unknown[] }>("GET", "/api/push", BOB)).body.devices).toHaveLength(1);
  });

  it("removes the caller's device only", async () => {
    const { json } = await household();
    await json("POST", "/api/push", ALICE, subscription(FCM));
    expect((await json<{ devices: unknown[] }>("DELETE", "/api/push", BOB, { endpoint: FCM })).body.devices).toEqual([]);
    expect((await json<{ devices: unknown[] }>("GET", "/api/push")).body.devices).toHaveLength(1);
    expect((await json<{ devices: unknown[] }>("DELETE", "/api/push", ALICE, { endpoint: FCM })).body.devices).toEqual([]);
  });

  it("exports the devices without their endpoints or keys", async () => {
    const { json } = await household();
    await json("POST", "/api/push", ALICE, subscription(FCM));
    const out = JSON.stringify((await json("GET", "/api/account/export")).body);
    expect(out).toContain('"pushDevices":[{');
    expect(out).not.toContain("fcm.googleapis.com");
  });

  it("says the reminders are not set up on a server without keys", async () => {
    const { json } = await testApp();
    expect((await json("GET", "/api/push")).body).toEqual({ publicKey: null, devices: [] });
    expect((await json("POST", "/api/push", ALICE, subscription(FCM))).status).toBe(503);
    expect((await json("POST", "/api/push/test")).status).toBe(503);
  });

  it("sends the test through the whole app to the push service, encrypted for the device", async () => {
    const push = fakePush();
    const app = createMaison({ db: sqliteDb(memoryDb()), auth: { mode: "local", userId: "local" }, samples: false, vapid: VAPID, pushFetch: push.fetch });
    const post = (path: string, body?: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    expect((await post("/api/push", subscription(APPLE))).status).toBe(201);
    expect(await (await post("/api/push/test")).json()).toMatchObject({ sent: 1, dropped: 0, failed: 0 });
    expect(push.calls[0]).toMatchObject({ url: APPLE, message: { title: "Maison" } });
  });

  it("ends the PC's local subscriptions when the first account takes its household", async () => {
    const db = sqliteDb(memoryDb());
    const store = new Store(db, () => NOW, counter());
    await store.ensureUser("local", "Moi");
    await store.householdFor("local", { samples: false });
    await store.addPush("local", { endpoint: FCM, p256dh: "k", auth: "a", deviceLabel: null });
    await store.ensureUser(ALICE, "Alice");
    await store.householdFor(ALICE, { adoptFrom: "local" });
    expect(await store.pushDevices("local")).toEqual([]);
    expect(await store.reminderMembers()).toEqual([]);
  });
});

describe("the reminder's configuration", () => {
  it("takes the VAPID keys from the environment, with a contact", () => {
    expect(vapidFromEnv({})).toBeUndefined();
    const env = { MAISON_VAPID_PUBLIC_KEY: KEYS.publicKey, MAISON_VAPID_PRIVATE_KEY: KEYS.privateKey };
    expect(vapidFromEnv(env, "https://maison.example")!.subject).toBe("https://maison.example");
    expect(vapidFromEnv({ ...env, MAISON_VAPID_SUBJECT: "mailto:someone@example.org" }, "https://maison.example")!.subject).toBe("mailto:someone@example.org"); // gitleaks:allow
    expect(() => vapidFromEnv(env, "http://localhost:8810")).toThrow(/MAISON_VAPID_SUBJECT/);
    expect(() => vapidFromEnv({ MAISON_VAPID_PUBLIC_KEY: KEYS.publicKey })).toThrow(/go together/);
    expect(() => vapidFromEnv({ ...env, MAISON_VAPID_PUBLIC_KEY: newVapidKeys().publicKey }, "https://maison.example")).toThrow(/^maison: .*not the private key/);
  });

  it("runs the passes in the server unless the host's scheduler does", () => {
    expect(remindersFrom({})).toBe("timer");
    expect(remindersFrom({ MAISON_REMINDERS: "off" })).toBe("off");
    expect(() => remindersFrom({ MAISON_REMINDERS: "cron" })).toThrow(/timer or off/);
  });
});

describe("the reminder on the page", () => {
  const base = { time: "08:00", publicKey: VAPID.publicKey, supported: true, permission: "default", subscribed: false, devices: [] };
  it("offers to turn it on, says why it cannot, or lists the devices", () => {
    expect(reminderHtml(null)).toBe("");
    expect(reminderHtml(base)).toContain('data-a="pushOn"');
    expect(reminderHtml(base)).toContain('id="reminder-time" type="time" step="300" value="08:00"');
    expect(reminderHtml({ ...base, publicKey: null })).toContain("pas encore configurés");
    expect(reminderHtml({ ...base, supported: false })).toContain("écran d’accueil");
    expect(reminderHtml({ ...base, permission: "denied" })).toContain("refusées");
    const on = reminderHtml({ ...base, subscribed: true, devices: [{ id: "d", deviceLabel: "Android <b>", createdAt: "2026-12-07T10:00:00.000Z", lastSentAt: null }] });
    for (const a of ["pushTest", "pushOff"]) expect(on).toContain(`data-a="${a}"`);
    expect(on).toContain("<b>Android &lt;b&gt;</b> · depuis le 7 déc. 2026");
  });
});
