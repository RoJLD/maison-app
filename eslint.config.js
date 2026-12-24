import js from "@eslint/js";
import tseslint from "typescript-eslint";

// The globals each runtime gives (named here rather than through another dependency).
const browser = Object.fromEntries(
  ["window", "document", "navigator", "location", "localStorage", "fetch", "Response", "Request", "URL", "URLSearchParams",
    "AbortController", "setTimeout", "clearTimeout", "console", "Intl", "Date", "Math", "Number", "ResizeObserver", "history", "FormData", "Blob", "CSS", "createImageBitmap", "atob", "btoa", "Notification"].map((g) => [g, "readonly"]),
);
const serviceWorker = { ...browser, self: "readonly", caches: "readonly", clients: "readonly" };
const node = Object.fromEntries(["process", "Buffer", "console", "URL"].map((g) => [g, "readonly"]));
// src/core runs in the page and in the API alike: only what both have.
const shared = Object.fromEntries(["Intl", "Date", "Math", "Number"].map((g) => [g, "readonly"]));

export default tseslint.config(
  { ignores: ["node_modules/", "dist/", "coverage/", "reports/", "plugins/", ".claude-plugin/", "devkit/", "bus/", "vendor/", "data/", "docs/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ["src/core/**/*.js"], languageOptions: { globals: shared } },
  { files: ["web/**/*.js"], languageOptions: { globals: browser } },
  { files: ["web/sw.js"], languageOptions: { globals: serviceWorker } },
  { files: ["tools/**/*.mjs", "*.config.*"], languageOptions: { globals: node } },
);
