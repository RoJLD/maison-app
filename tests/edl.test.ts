import { describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plan } from "../src/core/types.js";
import type { EdlPhoto } from "../src/store/store.ts";
import { fileBlobs, sniffImage } from "../src/store/blobs.ts";
import { MAX_PHOTO_BYTES } from "../src/api/input.ts";
import { ALICE, BOB, JPEG, PNG, testApp, TODAY } from "./app-helpers.ts";

async function withRoom() {
  const t = await testApp();
  const plan = (await t.json<Plan>("POST", "/api/rooms", ALICE, { nom: "Salon", usage: "salon", x: 0, y: 0, w: 4, h: 4 })).body;
  return { ...t, roomId: plan.rooms[0]!.id };
}

describe("the move-in record's photos (SPEC 2 #8)", () => {
  it("keeps a photo as a file and its row, dated today, and serves it back with its type", async () => {
    const { upload, call, json, blobs, roomId } = await withRoom();
    const res = await upload(`/api/edl?room=${roomId}&phase=entree&w=1600&h=1200&note=Rayure%20au%20sol`, JPEG);
    expect(res.status).toBe(201);
    const list = (await res.json()) as EdlPhoto[];
    expect(list).toEqual([{ id: expect.any(String), roomId, date: TODAY, phase: "entree", mime: "image/jpeg", bytes: JPEG.length, width: 1600, height: 1200, note: "Rayure au sol" }]);
    expect(blobs.size()).toBe(1);
    const photo = await call("GET", `/api/edl/${list[0]!.id}/photo`);
    expect(photo.headers.get("content-type")).toBe("image/jpeg");
    expect(new Uint8Array(await photo.arrayBuffer())).toEqual(JPEG);
    expect((await json<EdlPhoto[]>("GET", "/api/edl")).body).toHaveLength(1);
  });

  it("changes a photo's note and phase, and deletes it with its file", async () => {
    const { upload, json, blobs, roomId } = await withRoom();
    const [p] = (await (await upload(`/api/edl?room=${roomId}&w=10&h=10`, PNG, ALICE, "image/png")).json()) as EdlPhoto[];
    expect(p!.mime).toBe("image/png");
    expect(p!.phase).toBe("entree");
    expect((await json<EdlPhoto[]>("PATCH", `/api/edl/${p!.id}`, ALICE, { note: "Trou dans le mur", phase: "sortie" })).body[0]).toMatchObject({ note: "Trou dans le mur", phase: "sortie" });
    expect((await json("PATCH", `/api/edl/${p!.id}`, ALICE, { phase: "pendant" })).body).toMatchObject({ field: "phase" });
    expect((await json<EdlPhoto[]>("DELETE", `/api/edl/${p!.id}`)).body).toEqual([]);
    expect(blobs.size()).toBe(0);
  });

  it("refuses what is not an image, a photo too heavy, a bad description, another household's room", async () => {
    const { upload, roomId } = await withRoom();
    const text = new TextEncoder().encode("<svg onload=alert(1)>");
    expect(await (await upload(`/api/edl?room=${roomId}&w=10&h=10`, text, ALICE, "image/jpeg")).json()).toMatchObject({ field: "body" });
    expect(await (await upload(`/api/edl?room=${roomId}&w=10&h=10`, new Uint8Array(MAX_PHOTO_BYTES + 1).fill(0xff))).json()).toMatchObject({ field: "body" });
    expect(await (await upload(`/api/edl?room=${roomId}&w=0&h=10`, JPEG)).json()).toMatchObject({ field: "w" });
    expect(await (await upload(`/api/edl?room=${roomId}&w=10&h=10&phase=pendant`, JPEG)).json()).toMatchObject({ field: "phase" });
    expect(await (await upload(`/api/edl?room=${roomId}&w=10&h=10&date=hier`, JPEG)).json()).toMatchObject({ field: "date" });
    expect(await (await upload(`/api/edl?room=${roomId}&w=10&h=10`, JPEG, BOB)).json()).toMatchObject({ field: "room" });
  });

  it("keeps each household's photos to itself", async () => {
    const { upload, call, json, roomId } = await withRoom();
    const [p] = (await (await upload(`/api/edl?room=${roomId}&w=10&h=10`, JPEG)).json()) as EdlPhoto[];
    expect((await call("GET", `/api/edl/${p!.id}/photo`, BOB)).status).toBe(404);
    expect((await json("PATCH", `/api/edl/${p!.id}`, BOB, { note: "x" })).status).toBe(404);
    expect((await json("DELETE", `/api/edl/${p!.id}`, BOB)).status).toBe(404);
    expect((await json<EdlPhoto[]>("GET", "/api/edl", BOB)).body).toEqual([]);
  });

  it("removes a room's photo files with the room, and with the sample's clearing", async () => {
    const { upload, json, blobs, roomId } = await withRoom();
    await upload(`/api/edl?room=${roomId}&w=10&h=10`, JPEG);
    await upload(`/api/edl?room=${roomId}&w=10&h=10&phase=sortie`, JPEG);
    expect(blobs.size()).toBe(2);
    await json("DELETE", `/api/rooms/${roomId}`);
    expect(blobs.size()).toBe(0);
    const room2 = (await json<Plan>("POST", "/api/rooms", ALICE, { x: 0, y: 0 })).body.rooms[0]!.id;
    await upload(`/api/edl?room=${room2}&w=10&h=10`, JPEG);
    expect((await json("POST", "/api/plan/template", ALICE, { gabarit: "T2" })).body).toMatchObject({ field: "gabarit" });
    await json("POST", "/api/sample/clear");
    expect(blobs.size()).toBe(0);
  });

  it("lists the photos' rows in the export", async () => {
    const { upload, json, roomId } = await withRoom();
    await upload(`/api/edl?room=${roomId}&w=10&h=10`, JPEG);
    expect((await json<{ edl: unknown[] }>("GET", "/api/account/export")).body.edl).toHaveLength(1);
  });
});

describe("the blob store", () => {
  it("tells JPEG, PNG and WebP apart, and nothing else", () => {
    expect(sniffImage(JPEG)).toBe("image/jpeg");
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(new Uint8Array([...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode("WEBP")]))).toBe("image/webp");
    expect(sniffImage(new TextEncoder().encode("GIF89a"))).toBeNull();
    expect(sniffImage(new Uint8Array())).toBeNull();
  });

  it("keeps files in its folder, named by its own keys only", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "maison-blobs-")), "photos");
    const b = fileBlobs(dir);
    await b.put("edl-abc12345", JPEG);
    expect(readdirSync(dir)).toEqual(["edl-abc12345"]);
    expect(await b.get("edl-abc12345")).toEqual(JPEG);
    expect(await b.get("edl-missing1")).toBeNull();
    await b.delete("edl-abc12345");
    await b.delete("edl-abc12345");
    expect(readdirSync(dir)).toEqual([]);
    await expect(b.put("../escape", JPEG)).rejects.toThrow(/not a key/);
  });
});
