import path from "node:path";

import { keepDrive } from "../../../internal/pathIdentity/keepDrive";
import { RuntimeFilesystem } from "../../../launcher/internal/runtime/RuntimeFilesystem";
import { pluginInputAliasEntries } from "./pluginInputAliasEntries";

/**
 * Choose the paths a session follows for the host inputs of its plugin load.
 *
 * A change at a linked input can happen at its physical target, and replacing a
 * link selects another file even when the old target still has the same
 * contents. So a session follows the input, its target, each link on the way
 * and the first name that is missing behind one.
 *
 * An input without a recorded physical path is followed by its name alone. A
 * `deferred` input is left out: only its native plugin reads it, and that
 * plugin declares it among its own project inputs.
 *
 * @param load What the load reported. A physical path of `null` stands for an
 *   input that did not resolve.
 * @param rawEntry Receives each POSIX path whose bytes are no UTF-8, which no
 *   string can name.
 * @returns The inputs themselves, and every path to follow, which begins with
 *   them.
 * @evidence contracts/common.md#principled-implementation The physical paths are those the load observed. The links are read from the filesystem, component by component.
 * @evidence contracts/common.md#clear-and-simple-design One function decides what is followed. Its callers register and compare the paths in their own way.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An input without a physical record adds no guessed target. A path without a string form goes to the callback instead of being dropped here.
 * @evidence contracts/common.md#meaningful-documentation The prose states why four kinds of path are followed and which input is left out.
 * @evidence contracts/portability.md#os-neutral-implementation Native paths are kept as spelled. A target on a mapped drive keeps that drive, and byte paths stay bytes.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the inputs. Only linked and missing inputs are walked, and one walk shares the observed components.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Links are observed anew for each load.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The lists transfer to the caller, and nothing stays open.
 */
export function followedHostInputs(
  load: {
    deferredHostInputs: readonly string[];
    hostInputRealpaths: Readonly<Record<string, string | null>>;
    hostInputs: readonly string[];
  },
  rawEntry?: (file: Buffer) => void,
): { files: ReadonlySet<string>; inputs: readonly string[] } {
  const excluded = new Set(
    load.deferredHostInputs.map((file) => path.resolve(file)),
  );
  const inputs = load.hostInputs
    .map((file) => path.resolve(file))
    .filter((file) => !excluded.has(file));
  const files = new Set(inputs);
  const aliases: string[] = [];
  const targets = new Set<string>();
  for (const file of files) {
    const reported = load.hostInputRealpaths[file];
    if (reported === undefined) continue;
    const physical = reported === null ? null : keepDrive(file, reported);
    if (physical === file) continue;
    if (physical !== null) {
      const raw = RuntimeFilesystem.rawRealpath(physical);
      if (raw !== undefined) rawEntry?.(raw);
      else if (!physical.includes("\0")) targets.add(physical);
    }
    aliases.push(file);
  }
  for (const target of targets) files.add(target);
  for (const entry of pluginInputAliasEntries(aliases, {
    endpoint: "linked",
    rawEntry,
  }))
    files.add(entry);
  return { files, inputs };
}
