// The plan's imports and the photos shrunk on the device (SPEC §5.4c, §5.4g, §5.4h): a LiDAR scan read and parsed
// here, previewed and sent only on « Ajouter »; a plan from a photo, an image file (never the camera) shrunk here and
// sent to Claude only after « J’accepte ». Split out of app.js, which keeps the state and the drawing.
import { ApiError } from './api.js';
import { parseScan, ScanError } from '/core/scan.js';

/** The largest side a photo keeps (px): enough to see a scratch, light to send. */
export const PHOTO_MAX = 1600;

/** The largest side an invoice, a manual or a plan photographed keeps (px): its small print stays readable. */
export const DOC_MAX = 2400;

/** The heaviest scan file the page reads (a RoomPlan JSON of a whole flat is a few MB). */
export const SCAN_MAX = 30_000_000;

/** The photo as a JPEG of at most `max` px a side, turned as the camera held it. @param {Blob} file */
export async function shrink(file, max = PHOTO_MAX) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d')?.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.82));
  if (!blob) throw new Error('image');
  return { blob, width: c.width, height: c.height };
}

/** What the page says when a photo plan's reading fails, by the API's status. @param {unknown} er */
export function photoError(er) {
  if (!(er instanceof ApiError)) return 'Claude n’a pas répondu';
  if (er.status === 0) return 'Hors ligne, ou Claude a mis trop longtemps : réessaie';
  if (er.status === 422) return er.message;
  if (er.status === 429) return 'Les lectures du jour sont faites : réessaie demain';
  if (er.status === 502) return 'Claude n’a pas répondu ou a décliné cette image : réessaie plus tard, ou dessine le plan à la main';
  if (er.status === 503) return 'Lecture par Claude désactivée sur ce hub';
  return `Refusé : ${er.message}`;
}

/**
 * Wires the scan's and the photo's file inputs; answers what the page's buttons call.
 * @param {{state: any, api: any, render: () => void, drawPanel: () => void, toast: (m: string) => void}} ctx
 */
export function planImport({ state, api, render, drawPanel, toast }) {
  const show = () => {
    state.dim = '2d';
    render();
    document.getElementById('start')?.scrollIntoView({ block: 'start' });
  };

  /** The image's object URL let go, and the photo forgotten. */
  const dropPhoto = () => {
    if (state.photo?.url) URL.revokeObjectURL(state.photo.url);
    state.photo = null;
  };

  document.getElementById('scanFile')?.addEventListener('change', async (e) => {
    const input = /** @type {HTMLInputElement} */ (e.target), file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > SCAN_MAX) return toast('Fichier trop lourd pour un scan (30 Mo au plus)');
    try {
      const scan = parseScan(await file.text());
      const { remplacer } = await api.scanInfo().catch(() => ({ remplacer: false }));
      dropPhoto();
      state.scan = { scan, name: file.name, remplacer };
      show();
    } catch (er) {
      toast(er instanceof ScanError ? er.message : 'Scan illisible');
    }
  });

  document.getElementById('photoPlanFile')?.addEventListener('change', async (e) => {
    const input = /** @type {HTMLInputElement} */ (e.target), file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const [s, ai] = await Promise.all([shrink(file, DOC_MAX), api.ai().catch((/** @type {Error} */ er) => ({ enabled: false, why: er.message, cap: 0, used: 0 }))]);
      dropPhoto();
      state.scan = null;
      state.photo = { name: file.name, blob: s.blob, url: URL.createObjectURL(s.blob), ai, sending: false };
      show();
    } catch {
      toast('Image illisible');
    }
  });

  /** The consented image to Claude; its proposal becomes the scan's preview, the image beside it. */
  async function sendPhoto() {
    const p = state.photo;
    if (!p || p.sending || !p.ai.enabled) return;
    p.sending = true;
    drawPanel();
    try {
      const { scan } = await api.photoPlan(p.blob);
      const { remplacer } = await api.scanInfo().catch(() => ({ remplacer: false }));
      state.scan = { scan, name: p.name, remplacer, image: p.url };
      render();
    } catch (er) {
      p.sending = false;
      drawPanel();
      toast(photoError(er));
    }
  }

  return { dropPhoto, sendPhoto };
}
