import fs from "node:fs";
import path from "node:path";

/**
 * Remove the lint config evaluations nobody has written for thirty days, and
 * the temporary files of killed writers.
 *
 * An entry's name holds the content of its config, so every edit of a config
 * adds one and no later run asks for the old one again. A writer calls this
 * after it stored an evaluation, which only an edited or new config causes, so
 * a run whose config is stored never lists the directory. An entry still in use
 * that reaches the age costs one evaluation, which writes it again.
 *
 * @param directory The config cache directory.
 * @param now The wall clock in milliseconds.
 * @evidence contracts/common.md#principled-implementation An entry is only an accelerator, and its reader evaluates the config when it is gone, so age may decide.
 * @evidence contracts/common.md#clear-and-simple-design One pass with one age for each kind of file; the writer keeps placement and publication.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the two names this cache writes are removed, and only regular files.
 * @evidence contracts/common.md#meaningful-documentation The prose states why entries pile up, when the pass runs and what a removed entry costs.
 */
export function pruneConfigCache(
  directory: string,
  now: number = Date.now(),
): void {
  let names: string[];
  try {
    names = fs.readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names) {
    const kind = ENTRY.exec(name)?.[1];
    if (kind === undefined) continue;
    const file = path.join(directory, name);
    try {
      const stats = fs.lstatSync(file);
      if (
        stats.isFile() &&
        now - stats.mtimeMs >= (kind === "json" ? ENTRY_AGE_MS : STAGING_AGE_MS)
      )
        fs.unlinkSync(file);
    } catch {
      // Gone already, or left for a later pass.
    }
  }
}

/** `<key>.json`, or `<key>.<writer>.tmp` of this factory or the Go sidecar. */
const ENTRY = /^[0-9a-f]{64}\.(?:[0-9a-f.-]+\.)?(json|tmp)$/;

/** How long an evaluation stays after it was written. */
const ENTRY_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** A temporary file this old belongs to no running writer. */
const STAGING_AGE_MS = 60 * 60 * 1000;
