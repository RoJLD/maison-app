// Makes the daily reminder's VAPID key pair (SPEC §5.6, RFC 8292):
//   node tools/vapid-keys.mjs                 (pnpm vapid-keys)
// It prints the two lines for Maison's environment; nothing is written. The private key is a secret: the owner keeps it
// in the host's environment (user variables on the PC), never in the repo. A new pair ends every device's
// subscription: each one subscribes again from « Compte ».
import { createECDH } from 'node:crypto';

const ecdh = createECDH('prime256v1');
ecdh.generateKeys();
console.log("For Maison's environment (then restart Maison):");
console.log(`  MAISON_VAPID_PUBLIC_KEY=${ecdh.getPublicKey().toString('base64url')}`);
console.log(`  MAISON_VAPID_PRIVATE_KEY=${ecdh.getPrivateKey().toString('base64url')}`);
console.log('and, unless the app has an https origin, a contact: MAISON_VAPID_SUBJECT=mailto:<an address of yours>');
