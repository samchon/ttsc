import path from "node:path";

import { farmRecordToolDirectories } from "./farmRecordToolDirectories";

/**
 * Disable Farm's persistent cache when no location Farm can watch can hold a
 * project record: neither private storage on the root's drive nor the root's
 * own `.ttsc` (`farmRecordToolDirectories`). Farm ignores node_modules watch
 * dependencies and has no per-module persistent-cache switch. Without a record,
 * an edit made while Farm was stopped could leave an old transformed module in
 * its cache.
 *
 * @evidence contracts/common.md#principled-implementation The configuration hook keeps persistent caching whenever the private fallback on Farm's volume or the root's own `.ttsc` can host an ordinary record directory; a later write retains its own error handling.
 * @evidence contracts/common.md#clear-and-simple-design One root and the shared location query decide whether to copy the config with persistentCache disabled.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No probe file or nonignored project directory is created to test the candidate.
 * @evidence contracts/common.md#meaningful-documentation The comment explains the host limitation, invalidation failure and configuration-level fallback.
 * @evidence contracts/portability.md#os-neutral-implementation Native path resolution and filesystem access checks observe the candidate under the host's selected root and platform permissions.
 * @evidence contracts/performance.md#efficient-algorithms At most one ancestor walk observes existing fallback components and two lstat calls the local ones; the disabled case copies the configuration's own properties.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Writability is observed afresh on each configuration pass.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The warning set retains one spelling per refused root for the process lifetime, with no fixed cap. No probe file or handle is retained.
 */
export function farmPersistentCacheWithoutRecords<
  Config extends {
    compilation?: { persistentCache?: unknown };
    root?: string;
  },
>(config: Config, cwd: string): Config {
  if (config.compilation?.persistentCache === false) return config;
  const root = path.resolve(cwd, config.root ?? ".");
  if (farmRecordToolDirectories(root).next().done !== true) return config;
  if (!WARNED.has(root)) {
    WARNED.add(root);
    process.emitWarning(
      `@ttsc/unplugin: Farm's persistent cache is off for ${root}. ` +
        "Neither a writable same-volume temporary directory nor its own .ttsc can hold its project records.",
      { code: "TTSC_PROJECT_RECORD_UNWRITABLE" },
    );
  }
  return {
    ...config,
    compilation: { ...config.compilation, persistentCache: false },
  };
}

/** The host roots this process already warned about. */
const WARNED = new Set<string>();
