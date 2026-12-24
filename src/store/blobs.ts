// Where the photos live (ADR « architecture »: photos as files, never in the database): a small interface, files on
// Node, memory in the tests; an S3-compatible store would be another implementation.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface BlobStore {
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** The bytes, or null when the key holds nothing. */
  get(key: string): Promise<Uint8Array | null>;
  /** Removes the blob; a missing one is not an error. */
  delete(key: string): Promise<void>;
}

/** A key is the store's own name (letters, digits, dashes): never a path from the caller. */
const KEY = /^[a-z0-9-]{8,80}$/;
function checked(key: string): string {
  if (!KEY.test(key)) throw new Error(`blobs: not a key: ${key}`);
  return key;
}

/** Files in a folder, one per key. */
export function fileBlobs(dir: string): BlobStore {
  let ready: Promise<unknown> | null = null;
  const path = (key: string) => join(dir, checked(key));
  return {
    async put(key, bytes) {
      ready ??= mkdir(dir, { recursive: true });
      await ready;
      await writeFile(path(key), bytes);
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(path(key)));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw e;
      }
    },
    async delete(key) {
      await rm(path(key), { force: true });
    },
  };
}

/** In memory, for the tests. */
export function memoryBlobs(): BlobStore & { size(): number } {
  const m = new Map<string, Uint8Array>();
  return {
    async put(key, bytes) { m.set(checked(key), bytes); },
    async get(key) { return m.get(checked(key)) ?? null; },
    async delete(key) { m.delete(checked(key)); },
    size: () => m.size,
  };
}

/** An inventory file's type (wi-maison-inventory): a PDF (an invoice, a manual) or one of the images; null otherwise. */
export function sniffDocument(b: Uint8Array): "application/pdf" | "image/jpeg" | "image/png" | "image/webp" | null {
  if (b.length >= 5 && String.fromCharCode(...b.slice(0, 5)) === "%PDF-") return "application/pdf";
  return sniffImage(b);
}

/** The image type the bytes start with (JPEG, PNG, WebP), or null: what the browser will be told it is. */
export function sniffImage(b: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return "image/png";
  if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}
