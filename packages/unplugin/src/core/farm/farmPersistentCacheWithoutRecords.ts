import path from "node:path";

import { prepareProjectRecordDirectory } from "../bridge/prepareProjectRecordDirectory";
import { farmRecordFallback } from "./farmRecordFallback";

/**
 * Disable Farm's persistent cache when no project record can be written: the
 * root's own `node_modules/.cache/ttsc/unplugin` cannot hold one, and neither
 * can the same-volume fallback (`farmRecordFallback`). Farm has no per-module
 * persistent-cache switch, so without a record an edit made while Farm was
 * stopped could leave an old transformed module in its cache. A record Farm
 * holds as a watch file is revalidated when Farm starts again, below
 * `node_modules` as anywhere else (measured on Farm 1.7.11 and 2.0.1).
 *
 * @evidence contracts/common.md#principled-implementation The configuration hook keeps persistent caching whenever the default record directory or the private fallback on Farm's volume can host an ordinary record directory; a later write retains its own error handling.
 * @evidence contracts/common.md#clear-and-simple-design The default location's probe and the fallback query, in the order records are written, decide whether to copy the config with persistentCache disabled.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No probe file or nonignored project directory is created to test the candidate.
 * @evidence contracts/common.md#meaningful-documentation The comment explains the host limitation, invalidation failure and configuration-level fallback.
 * @evidence contracts/portability.md#os-neutral-implementation Native path resolution and filesystem access checks observe the candidate under the host's selected root and platform permissions.
 * @evidence contracts/performance.md#efficient-algorithms The default location's bounded component walk runs first, and the fallback's ancestor walk only when it refuses; the disabled case copies the configuration's own properties.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Writability is observed afresh on each configuration pass.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The warning set retains one spelling per refused root for the process lifetime, with no fixed cap. No probe file or handle is retained.
 */
export function farmPersistentCacheWithoutRecords<
  Config extends {
    compilation?: { persistentCache?: unknown };
    root?: string;
  },
>(
  config: Config,
  cwd: string,
  /** Qualifies the fallback record storage of a Farm root. */
  recordFallback: (root: string) => string | undefined = farmRecordFallback,
): Config {
  if (config.compilation?.persistentCache === false) return config;
  const root = path.resolve(cwd, config.root ?? ".");
  if (
    prepareProjectRecordDirectory.available(root) ||
    recordFallback(root) !== undefined
  )
    return config;
  if (!WARNED.has(root)) {
    WARNED.add(root);
    process.emitWarning(
      `@ttsc/unplugin: Farm's persistent cache is off for ${root}. ` +
        "Neither its node_modules/.cache nor a writable same-volume directory can hold its project records.",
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
