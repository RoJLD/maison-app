// This install's deploy profile (SPEC §5.1), kept in data/profile.json (out of git) and written by install.ps1:
//   local    (no file) one user on 127.0.0.1, no sign-in
//   network  the same server reached through an HTTPS address: Tailscale serve's own (a ts.net name) or an entry proxy's
//            (`entry`: e.g. a public entry proxy forwarding over the tailnet); passkey accounts at that origin, only
//            the first one signing up, labels linking to it, the local user's household taken by the first account;
//            with an entry proxy, `via` is the tailnet `name:port` Tailscale serve answers, the Host the proxy sends
// The server, the launcher and the hub's launch all read it, so they agree. An environment variable set by hand wins.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const PROFILE_FILE = join(import.meta.dirname, "..", "..", "data", "profile.json");

export type Profile = { profile: "local" } | { profile: "network"; origin: string; via?: string };

const ORIGIN = /^https:\/\/[^/]+$/;
const VIA = /^[a-z0-9.-]+:\d+$/i;

/** The profile in `path`; local when there is no file. A malformed file is refused, not ignored. */
export function readProfile(path: string = PROFILE_FILE): Profile {
  if (!existsSync(path)) return { profile: "local" };
  let v: unknown;
  try {
    // A byte-order mark (Windows PowerShell's UTF-8, a hand edit in Notepad) is not part of the JSON.
    const text = readFileSync(path, "utf8");
    v = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    throw new Error(`maison: ${path} is not JSON`);
  }
  const o = v as { profile?: unknown; origin?: unknown; via?: unknown };
  if (o?.profile === "local") return { profile: "local" };
  if (o?.profile === "network") {
    if (typeof o.origin !== "string" || !ORIGIN.test(o.origin)) throw new Error(`maison: ${path}: a network profile needs an https origin such as https://pc.example.ts.net:8810`);
    if (o.via === undefined || o.via === null) return { profile: "network", origin: o.origin };
    if (typeof o.via !== "string" || !VIA.test(o.via)) throw new Error(`maison: ${path}: via must be a host:port such as pc.tailnet.example:8810`);
    return { profile: "network", origin: o.origin, via: o.via };
  }
  throw new Error(`maison: ${path}: profile must be local or network`);
}

/** The environment the server runs with: the profile's values where the environment does not set its own. */
export function envWithProfile(env: Record<string, string | undefined>, p: Profile): Record<string, string | undefined> {
  if (p.profile === "local") return env;
  return {
    MAISON_AUTH: "passkey",
    MAISON_ORIGIN: p.origin,
    MAISON_PUBLIC_ORIGIN: p.origin,
    MAISON_ADOPT_LOCAL: "1",
    // reachable from beyond this PC (an entry proxy may open it to the internet): only the first account signs up
    MAISON_SIGNUP: "first",
    ...(p.via ? { MAISON_VIA_HOST: p.via } : {}),
    ...Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== "")),
  };
}
