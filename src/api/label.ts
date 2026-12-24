// An appliance's QR label (SPEC §5.4): an SVG the server makes, encoding the link that opens the appliance's card,
// <origin>/a/<id>. The page shows it as an image and prints it; it needs no script of its own.
import qrcode from "qrcode-generator";

/** The link a label encodes. */
export function labelUrl(origin: string, deviceId: string): string {
  return `${origin.replace(/\/+$/, "")}/a/${encodeURIComponent(deviceId)}`;
}

/** A module's size in the SVG, and the quiet zone around the code: 4 modules, as the QR standard asks. */
const CELL = 4;
const QUIET_MODULES = 4;

/** The label's SVG: the QR (error correction M, a 4-module quiet zone), scalable to any print size. */
export function labelSvg(url: string): string {
  const qr = qrcode(0, "M");
  qr.addData(url);
  qr.make();
  // the library's margin is in pixels, not modules
  return qr.createSvgTag({ cellSize: CELL, margin: CELL * QUIET_MODULES, scalable: true });
}
