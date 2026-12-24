import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The page imports the core as the server serves it (/core/...); the tests take the same files from src/core.
    alias: [{ find: /^\/core\//, replacement: fileURLToPath(new URL("./src/core/", import.meta.url)) }],
  },
  test: {
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**", "web/view.js", "web/api.js", "web/outside.js"],
      reporter: ["text", "json-summary"],
      reportsDirectory: "coverage",
    },
  },
});
