import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../../packages/ttsc/lib/launcher/internal/watch/WatchInputChange.js";

/**
 * Tell whether a watch notification of `kind` reports the edited `file`.
 *
 * A notification without a path still belongs to its lane. A project
 * notification may name a directory instead of the file: when every reconciled
 * change lies below one directory, the watch reports that directory, as it does
 * when a missing tree is created.
 */
export function attendsWatchInput(
  change: WatchInputChange,
  kind: WatchInputChange["kind"],
  file: string,
): boolean {
  if (change.kind !== kind) return false;
  if (change.path === undefined) return true;
  if (!fs.existsSync(change.path) || !fs.existsSync(file)) return false;
  const changed = fs.realpathSync.native(change.path);
  const target = fs.realpathSync.native(file);
  if (changed === target) return true;
  if (kind !== "project" || !fs.statSync(change.path).isDirectory())
    return false;
  const relative = path.relative(changed, target);
  return (
    relative !== "" &&
    !path.isAbsolute(relative) &&
    relative !== ".." &&
    !relative.startsWith(".." + path.sep)
  );
}
