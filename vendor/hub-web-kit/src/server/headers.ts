// The guards a page's responses carry on every host, Node or Workers: the content security policy, nosniff and no
// referrer; and the check of a configured origin. No Node import: the Workers entry takes this file too (ADR-017).

/**
 * The page's policy: its own origin only; inline styles for the devkit's panel and SVG; images from the page and
 * data: URLs. Radar's (the stricter of the two apps': Plantes adds blob: images, which it now asks with cspWith).
 */
export const DEFAULT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; " +
  "manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

/** The paths that answer JSON, not a page: no CSP there (both apps' choice). */
export const API_PREFIXES: readonly string[] = ["/api/", "/auth/"];

export interface HeaderOptions {
  /** The page's policy (DEFAULT_CSP, or cspWith(...) to widen one directive). */
  csp?: string;
  /** The paths without a CSP (API_PREFIXES). */
  apiPrefixes?: readonly string[];
}

const SOURCE = /^[^\s;,]+$/;

/**
 * A policy that adds sources to some directives of `base`, a directive it lacks appended at the end:
 * `cspWith({ "img-src": ["blob:"] })`. A source with a space, a semicolon or a comma is refused.
 */
export function cspWith(extra: Record<string, readonly string[]>, base: string = DEFAULT_CSP): string {
  const directives = base
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => d.split(/\s+/));
  for (const [name, sources] of Object.entries(extra)) {
    if (!/^[a-z-]+$/.test(name)) throw new Error(`cspWith: not a directive: ${name}`);
    for (const s of sources) if (!SOURCE.test(s)) throw new Error(`cspWith: not a source: ${s}`);
    const found = directives.find((d) => d[0] === name);
    if (found) for (const s of sources) if (!found.includes(s)) found.push(s);
    if (!found) directives.push([name, ...sources]);
  }
  return directives.map((d) => d.join(" ")).join("; ");
}

/** Whether a path answers JSON (no CSP). */
export function isApiPath(path: string, prefixes: readonly string[] = API_PREFIXES): boolean {
  return prefixes.some((p) => path.startsWith(p));
}

/** Sets the guards on a response's headers: nosniff and no referrer everywhere, the CSP outside the API. */
export function setSecurityHeaders(headers: Headers, path: string, options: HeaderOptions = {}): void {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  if (!isApiPath(path, options.apiPrefixes)) headers.set("Content-Security-Policy", options.csp ?? DEFAULT_CSP);
}

/**
 * Checks a configured origin (`https://host` or `http://host:port`, nothing after it) and answers it. Plantes'
 * check, tightened to a host name: a path, a user, a query or a stray character is refused.
 */
export function originFrom(raw: string, name = "origin"): string {
  if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(raw)) {
    throw new Error(`${name} must be an origin such as https://host, not ${raw}`);
  }
  return raw;
}

/** The Host header an origin's requests carry (`host` or `host:port`). */
export function hostOf(origin: string): string {
  return new URL(originFrom(origin)).host;
}
