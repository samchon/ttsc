import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Return whether `metaUrl` is the Node entry module across Node >= 22.15.0.
 *
 * Node added `import.meta.main` in 22.18 / 24.x; on older Node 22 releases
 * (including the 22.15.0 `engines.node` floor), `metaMain` is `undefined`. When
 * `metaMain` is boolean, honor it directly; otherwise compare the resolved
 * entry path from `entryArg` against `fileURLToPath(metaUrl)`.
 */
export function isMainModule(
  metaUrl,
  entryArg = process.argv[1],
  metaMain = undefined,
) {
  if (typeof metaMain === "boolean") return metaMain;
  if (typeof entryArg !== "string" || entryArg.length === 0) return false;
  const modulePath = canonicalPath(fileURLToPath(metaUrl));
  const entryPath = canonicalPath(path.resolve(entryArg));
  return process.platform === "win32"
    ? modulePath.toLowerCase() === entryPath.toLowerCase()
    : modulePath === entryPath;
}

function canonicalPath(filePath) {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}
