// Makes a read token for another app of the hub (Plantes) to read Maison's zones API (SPEC §5.3):
//   node tools/zones-token.mjs plantes        (pnpm zones-token plantes)
// It prints the token, for the other app's configuration, and the line for Maison's environment, which holds only the
// token's SHA-256. Nothing is written: the owner puts each where it goes. To revoke, take the line out of Maison's.
import { createHash, randomBytes } from 'node:crypto';

const app = process.argv[2];
if (!app || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(app)) {
  console.error('usage: node tools/zones-token.mjs <app>   (the reading app, e.g. plantes)');
  process.exit(2);
}
const token = randomBytes(32).toString('base64url');
const hash = createHash('sha256').update(token).digest('hex');
console.log(`For ${app} (its read token, Authorization: Bearer <token>):\n  ${token}`);
console.log(`For Maison (MAISON_ZONES_TOKENS, comma-separated with the other apps' entries):\n  ${app}:${hash}`);
