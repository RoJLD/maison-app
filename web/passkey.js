// The browser's side of a passkey: the server's options (JSON, base64url) into navigator.credentials, and the
// credential back into JSON for the server (the shapes of @simplewebauthn/server). Taken from Radar's web/passkey.js.
// Tested by tests/web.test.ts.

/** @param {string} s base64url */
export const b64urlToBuf = (s) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0)).buffer;
};
/** @param {ArrayBuffer} buf */
export const bufToB64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** @param {{id: string}[] | undefined} list */
const descriptors = (list) => (list || []).map((d) => ({ ...d, id: b64urlToBuf(d.id) }));

/** @param {any} json the server's registration options */
export function creationOptions(json) {
  return { ...json, challenge: b64urlToBuf(json.challenge), user: { ...json.user, id: b64urlToBuf(json.user.id) }, excludeCredentials: descriptors(json.excludeCredentials) };
}

/** @param {any} json the server's authentication options */
export function requestOptions(json) {
  return { ...json, challenge: b64urlToBuf(json.challenge), allowCredentials: descriptors(json.allowCredentials) };
}

/** @param {any} cred the browser's new credential */
export function registrationJSON(cred) {
  const r = cred.response;
  return {
    id: cred.id,
    rawId: bufToB64url(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
    clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
    response: {
      clientDataJSON: bufToB64url(r.clientDataJSON),
      attestationObject: bufToB64url(r.attestationObject),
      transports: r.getTransports ? r.getTransports() : [],
    },
  };
}

/** @param {any} cred the browser's assertion */
export function authenticationJSON(cred) {
  const r = cred.response;
  return {
    id: cred.id,
    rawId: bufToB64url(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
    clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
    response: {
      clientDataJSON: bufToB64url(r.clientDataJSON),
      authenticatorData: bufToB64url(r.authenticatorData),
      signature: bufToB64url(r.signature),
      userHandle: r.userHandle ? bufToB64url(r.userHandle) : undefined,
    },
  };
}

/** Whether this browser can use a passkey here (WebAuthn needs a secure context: https or localhost). */
export const passkeysAvailable = () => typeof window !== 'undefined' && window.isSecureContext && 'PublicKeyCredential' in window;

/**
 * Sign-up (a new account named displayName) or, signed in, another passkey for the account.
 * @param {{authPost: (path: string, body?: object) => Promise<any>}} api
 * @param {{displayName?: string, deviceLabel?: string}} [opts]
 */
export async function registerPasskey(api, { displayName, deviceLabel } = {}) {
  const options = await api.authPost('register/options', displayName ? { displayName } : {});
  const cred = await navigator.credentials.create({ publicKey: creationOptions(options) });
  return api.authPost('register/verify', { response: registrationJSON(cred), deviceLabel });
}

/** @param {{authPost: (path: string, body?: object) => Promise<any>}} api */
export async function signInWithPasskey(api) {
  const options = await api.authPost('login/options');
  const cred = await navigator.credentials.get({ publicKey: requestOptions(options) });
  return api.authPost('login/verify', { response: authenticationJSON(cred) });
}

/** A short name for the device a passkey is made on, from the browser's platform. */
export function deviceLabel(ua = navigator.userAgent) {
  if (/iPhone|iPad/.test(ua)) return 'iPhone / iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Mac OS X/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'PC Windows';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Appareil';
}
