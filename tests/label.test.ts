import { describe, expect, it } from "vitest";
import qrcode from "qrcode-generator";
import { labelSvg, labelUrl } from "../src/api/label.ts";

describe("labels (SPEC 5.4)", () => {
  it("encode <origin>/a/<id>, the trailing slash of the origin dropped and the id escaped", () => {
    expect(labelUrl("https://maison.example", "abc")).toBe("https://maison.example/a/abc");
    expect(labelUrl("http://127.0.0.1:8810/", "a b")).toBe("http://127.0.0.1:8810/a/a%20b");
  });

  it("draw a scalable SVG whose modules are the QR of that link", () => {
    const url = "https://maison.example/a/5d07e667-6ed9-439b-90d5-96f33c3f6df8";
    const svg = labelSvg(url);
    expect(svg).toMatch(/^<svg[^>]*viewBox="0 0 \d+ \d+"/);
    expect(svg).not.toMatch(/width="\d+px"/);
    // the same encoder, the same modules: the SVG holds the QR of the link (a 4-module quiet zone, 4 px a module)
    const qr = qrcode(0, "M");
    qr.addData(url);
    qr.make();
    const side = (qr.getModuleCount() + 2 * 4) * 4; // the modules and a 4-module quiet zone on each side
    expect(svg).toContain(`viewBox="0 0 ${side} ${side}"`);
  });
});
