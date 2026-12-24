// The accounts' rows: passkeys, sessions, pending challenges. A session's token is kept only as its SHA-256.
// Taken from Radar's (RoJLD/radar src/auth/accounts.ts); a kit piece later (wi-brain-hub-apps-kit-accounts).
import type { SqlDb } from "@hub/web-kit/store";

/** The SHA-256 of a text, hexadecimal (WebCrypto: Node and Workers alike). */
export async function sha256(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface Passkey {
  id: string; // base64url credential id
  userId: string;
  publicKey: string; // base64url COSE key
  counter: number;
  transports: string[];
  deviceLabel: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface Challenge {
  id: string;
  challenge: string;
  kind: "register" | "login";
  userId: string | null;
  displayName: string | null;
  expiresAt: string;
}

interface PasskeyRow {
  id: string;
  user_id: string;
  public_key: string;
  counter: number;
  transports: string;
  device_label: string | null;
  created_at: string;
  last_used_at: string | null;
}

const toPasskey = (r: PasskeyRow): Passkey => ({
  id: r.id,
  userId: r.user_id,
  publicKey: r.public_key,
  counter: r.counter,
  transports: JSON.parse(r.transports) as string[],
  deviceLabel: r.device_label,
  createdAt: r.created_at,
  lastUsedAt: r.last_used_at,
});

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A random token, base64url (256 bits by default). */
export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}


export const SESSION_DAYS = 30;
export const CHALLENGE_MINUTES = 5;

export class Accounts {
  constructor(
    private readonly db: SqlDb,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private iso(offsetMs = 0): string {
    return new Date(this.now().getTime() + offsetMs).toISOString();
  }

  async ensureUser(id: string, displayName: string): Promise<void> {
    await this.db.run("INSERT OR IGNORE INTO users (id, display_name, created_at) VALUES (?, ?, ?)", [id, displayName, this.iso()]);
  }

  async displayName(userId: string): Promise<string | null> {
    return (await this.db.first<{ display_name: string }>("SELECT display_name FROM users WHERE id = ?", [userId]))?.display_name ?? null;
  }

  // --- challenges: stored at the options step, taken once at the verify step ---

  async putChallenge(c: Omit<Challenge, "id" | "expiresAt">): Promise<string> {
    await this.db.run("DELETE FROM auth_challenges WHERE expires_at < ?", [this.iso()]);
    const id = randomToken(24);
    await this.db.run(
      "INSERT INTO auth_challenges (id, challenge, kind, user_id, display_name, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
      [id, c.challenge, c.kind, c.userId, c.displayName, this.iso(CHALLENGE_MINUTES * 60_000)],
    );
    return id;
  }

  /** The challenge of that kind, removed as it is read; null when unknown, used or expired. */
  async takeChallenge(id: string | undefined, kind: Challenge["kind"]): Promise<Challenge | null> {
    if (!id) return null;
    const r = await this.db.first<{ id: string; challenge: string; kind: Challenge["kind"]; user_id: string | null; display_name: string | null; expires_at: string }>(
      "SELECT * FROM auth_challenges WHERE id = ?",
      [id],
    );
    await this.db.run("DELETE FROM auth_challenges WHERE id = ?", [id]);
    if (!r || r.kind !== kind || r.expires_at < this.iso()) return null;
    return { id: r.id, challenge: r.challenge, kind: r.kind, userId: r.user_id, displayName: r.display_name, expiresAt: r.expires_at };
  }

  // --- passkeys ---

  async addPasskey(p: Omit<Passkey, "createdAt" | "lastUsedAt">): Promise<void> {
    await this.db.run(
      "INSERT INTO credentials (id, user_id, public_key, counter, transports, device_label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [p.id, p.userId, p.publicKey, p.counter, JSON.stringify(p.transports), p.deviceLabel, this.iso()],
    );
  }

  async passkey(id: string): Promise<Passkey | null> {
    const r = await this.db.first<PasskeyRow>("SELECT * FROM credentials WHERE id = ?", [id]);
    return r ? toPasskey(r) : null;
  }

  /** Whether any account has a passkey yet (the « first » sign-up rule). */
  async hasAccounts(): Promise<boolean> {
    return (await this.db.first("SELECT 1 AS x FROM credentials LIMIT 1")) !== null;
  }

  async passkeysOf(userId: string): Promise<Passkey[]> {
    return (await this.db.all<PasskeyRow>("SELECT * FROM credentials WHERE user_id = ? ORDER BY created_at", [userId])).map(toPasskey);
  }

  async usePasskey(id: string, counter: number): Promise<void> {
    await this.db.run("UPDATE credentials SET counter = ?, last_used_at = ? WHERE id = ?", [counter, this.iso(), id]);
  }

  // --- sessions ---

  /** A new session for the user: the token for the cookie (only its hash is stored). */
  async openSession(userId: string): Promise<{ token: string; expiresAt: string }> {
    await this.db.run("DELETE FROM sessions WHERE expires_at < ?", [this.iso()]);
    const token = randomToken();
    const expiresAt = this.iso(SESSION_DAYS * 86_400_000);
    await this.db.run("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)", [await sha256(token), userId, this.iso(), expiresAt]);
    return { token, expiresAt };
  }

  /** The user of a session token, or null when unknown or expired. */
  async sessionUser(token: string | undefined): Promise<string | null> {
    if (!token) return null;
    const r = await this.db.first<{ user_id: string; expires_at: string }>("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?", [await sha256(token)]);
    return r && r.expires_at > this.iso() ? r.user_id : null;
  }

  async closeSession(token: string | undefined): Promise<void> {
    if (token) await this.db.run("DELETE FROM sessions WHERE token_hash = ?", [await sha256(token)]);
  }
}
