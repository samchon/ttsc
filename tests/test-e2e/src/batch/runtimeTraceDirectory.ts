import fs from "node:fs";
import path from "node:path";

/**
 * Allocates one runtime observation directory under the active CI sink or the
 * caller's owned fixture. A fresh suffix keeps separate requests, fixtures and
 * retries from claiming another writer's observations.
 */
export function runtimeTraceDirectory(owner: string, name: string): string {
  const root = process.env.TTSC_E2E_TRACE ?? owner;
  if (!path.isAbsolute(root))
    throw new Error("Runtime observation directory must be absolute");
  fs.mkdirSync(root, { recursive: true });
  return fs.mkdtempSync(path.join(root, name + "-"));
}
