// Maison's migrations folder, which the hub kit's runner applies (`migrate(db, MIGRATIONS_DIR)`,
// @hub/web-kit/store/sqlite) and wrangler would apply to D1: the same files. Node only.
import { join } from "node:path";

export const MIGRATIONS_DIR = join(import.meta.dirname, "..", "..", "migrations");
