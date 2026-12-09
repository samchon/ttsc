import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { isPathWithin } from "../../plugin/internal/source/isPathWithin";
import { pruneCacheFileRoot } from "../../plugin/internal/source/pruneCacheFileRoot";
import { SingleRootConfigPlacement } from "./SingleRootConfigPlacement";
import { RuntimeFilesystem } from "./runtime/RuntimeFilesystem";

/**
 * The private configs ttsx keeps on disk below a project's config between runs:
 * a checked single root's, and a project build's that restates its default
 * exclude.
 *
 * A stored runtime build is proven by replaying what its compiler read, the
 * config it was given included, so every run of the same request must give the
 * same file, rewritten only when its bytes change. The file lies in the
 * `ttsx-configs` part of the default cache root below the owning config
 * (`SingleRootConfigPlacement`), where the compiler's type search from it is
 * the owning config's, and is collected there.
 *
 * @evidence contracts/common.md#principled-implementation One placement and one write rule serve every kept config, so a replayed config is the file its build read.
 * @evidence contracts/common.md#clear-and-simple-design Three members: keep a config, and the two type-search tests its placement and the single-root mirror share.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A place that would change the type search, or a cache that cannot be written, keeps nothing instead of guessing another place.
 * @evidence contracts/common.md#meaningful-documentation The prose states why the file is kept, where and when it is rewritten.
 * @evidence contracts/portability.md#os-neutral-implementation node:path builds coordinates; rename publishes a whole file on every platform.
 * @evidence contracts/performance.md#efficient-algorithms One read of the kept bytes, and a write only when they change.
 * @evidence contracts/performance.md#reuse-equivalent-work An unchanged config is not rewritten, so its stamps stay what the stored build's proof recorded.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Keeping collects the part by its entry age, and `ttsc clean` removes it.
 */
export namespace KeptPrivateConfig {
  /**
   * Keep `text` as the private config `name` below `configDir`.
   *
   * @param configDir The owning config's directory.
   * @param name The file name, unique for the request it serves.
   * @param text The config text.
   * @returns The kept file, or undefined when no place below the owning config
   *   keeps its type search or the cache cannot be written.
   * @evidence contracts/common.md#principled-implementation The kept place is the one whose type search equals the owning config's, and the file changes only with its bytes.
   * @evidence contracts/common.md#clear-and-simple-design One call places, collects and writes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Any failure keeps nothing; the caller builds without the kept config.
   * @evidence contracts/common.md#meaningful-documentation Parameters, result and the undefined case are described.
   * @evidence contracts/portability.md#os-neutral-implementation A staged write and rename publish one whole file.
   * @evidence contracts/performance.md#efficient-algorithms One read, and one write and rename only when the bytes change.
   * @evidence contracts/performance.md#reuse-equivalent-work An equal config is left as it is.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Collection of the part runs before the write.
   */
  export function keep(
    configDir: string,
    name: string,
    text: string,
  ): string | undefined {
    try {
      const directory = SingleRootConfigPlacement.keptDirectory(configDir);
      if (!preservesTypeSearch(directory, configDir)) return undefined;
      const file = path.join(directory, name);
      pruneCacheFileRoot(directory);
      let held: string | undefined;
      try {
        held = fs.readFileSync(file, "utf8");
      } catch (error) {
        if (!RuntimeFilesystem.isMissingPathError(error)) return undefined;
      }
      if (held === text) return file;
      fs.mkdirSync(directory, { recursive: true });
      // Published by a rename, so a concurrent run reads one whole config.
      const staging = `${file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
      fs.writeFileSync(staging, text, { encoding: "utf8", flag: "wx" });
      try {
        fs.renameSync(staging, file);
      } catch (error) {
        fs.rmSync(staging, { force: true });
        throw error;
      }
      return file;
    } catch {
      // An unwritable cache keeps no config.
      return undefined;
    }
  }

  /**
   * Whether a config in `directory` searches the same dependency installations
   * as one in `configDir`: it lies below `configDir` with no installation in
   * between.
   *
   * @param directory Where a private config would go.
   * @param configDir The owning config's directory.
   * @returns Whether the type search is kept.
   * @evidence contracts/common.md#principled-implementation The compiler searches node_modules of the config's ancestors, so only an ancestor between the two can change the search.
   * @evidence contracts/common.md#clear-and-simple-design One walk from the place to the owning directory.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A place outside the owning directory is refused.
   * @evidence contracts/common.md#meaningful-documentation Parameters and result are described.
   * @evidence contracts/portability.md#os-neutral-implementation The owner is compared by its native realpath.
   * @evidence contracts/performance.md#efficient-algorithms One realpath and one probe per intervening directory.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A query over the current filesystem.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function preservesTypeSearch(
    directory: string,
    configDir: string,
  ): boolean {
    const owner = fs.realpathSync.native(configDir);
    if (!isPathWithin(directory, owner)) return false;
    for (
      let candidate = directory;
      path.relative(owner, candidate) !== "";
      candidate = path.dirname(candidate)
    ) {
      if (dependencyDirectory(candidate) !== undefined) return false;
    }
    return true;
  }

  /**
   * The dependency installation of `ancestor`, retaining its alias for a byte
   * path, or undefined when it has none.
   *
   * @param ancestor A directory the dependency search walks through.
   * @returns The installation's directory, or undefined.
   * @evidence contracts/common.md#principled-implementation An installation is a node_modules entry that resolves to a directory.
   * @evidence contracts/common.md#clear-and-simple-design One probe per directory.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only a missing entry means none; other failures propagate.
   * @evidence contracts/common.md#meaningful-documentation Parameter and result are described.
   * @evidence contracts/portability.md#os-neutral-implementation A raw byte target keeps its alias, which the native API can open.
   * @evidence contracts/performance.md#efficient-algorithms One realpath and one stat.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A query over the current filesystem.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function dependencyDirectory(ancestor: string): string | undefined {
    const candidate = path.join(ancestor, "node_modules");
    try {
      const target = RuntimeFilesystem.realpathWitness(candidate);
      const bytes = RuntimeFilesystem.rawRealpath(target);
      if (!fs.statSync(bytes ?? target).isDirectory()) return undefined;
      return bytes === undefined ? target : candidate;
    } catch (error) {
      if (!RuntimeFilesystem.isMissingPathError(error)) throw error;
      return undefined;
    }
  }
}
