import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";
import { resolveFilesystemPath } from "ttsc/path-identity";

import { graphInputObservationCompatible } from "./graphInputObservationCompatible";

/**
 * Normalize one untrusted predicate proof without filling missing predicates.
 *
 * Malformed, empty or contradictory records return undefined. Present directory
 * lists require a string in every slot and are copied. Linked directories
 * remain independently observable when a project walk owns the names.
 * Successful read hashes
 * must be lowercase SHA-256 text, a read's manifest projection must be text
 * (its replay rejects one naming no compiler line), and successful realpaths
 * must be absolute in the producer's platform semantics. Unknown fields are
 * ignored; absent supported predicates remain unknown.
 *
 * @evidence contracts/common.md#principled-implementation Own-property checks distinguish an omitted predicate from an explicit result, schema checks establish supported value shapes, and compatibility rejects contradictory normalized states without adding new observations.
 * @evidence contracts/common.md#clear-and-simple-design Parsing produces one detached observation and delegates cross-predicate meaning to graphInputObservationCompatible, keeping host filesystem replay outside this boundary.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Protocol hash syntax and absolute-realpath checks validate genuine producer data; neither missing predicates nor malformed evidence receive fabricated values.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain undefined outcomes, copied lists, hash form, platform interpretation and unknown versus absent fields with documentation-skill paragraph and tag separation.
 * @evidence contracts/portability.md#os-neutral-implementation The declared producer platform chooses realpath parsing and resolution, while the host platform is only the default; native case behavior is not inferred or rewritten by this structural parser.
 * @evidence contracts/performance.md#efficient-algorithms Each native predicate is validated/copied once with a kind/scope uniqueness Set; work includes digest/path text and retained predicate count. Each of E entry-list slots is validated and copied in one indexed traversal; missing slots yield undefined rather than being skipped. Hash syntax and producer-path normalization add work proportional to their supplied text, while other predicate fields are fixed in number. Temporary space is O(E) copied string references plus normalized path text; immutable entry strings are shared, not reread from the filesystem.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Keeps no cache of its own and computes each value once.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Acquires no handle, timer or retained state of its own.
 */
export function normalizeGraphInputObservation(
  value: unknown,
  platform: NodeJS.Platform = process.platform,
): ITtscCompilerTransformation.IInputObservation | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const entry = value as Record<string, unknown>;
  const observation: ITtscCompilerTransformation.IInputObservation = {};
  if (Object.prototype.hasOwnProperty.call(entry, "nativePredicates")) {
    if (
      !Array.isArray(entry.nativePredicates) ||
      entry.nativePredicates.length === 0
    )
      return undefined;
    const native: NonNullable<
      ITtscCompilerTransformation.IInputObservation["nativePredicates"]
    > = [];
    const kinds = new Set<string>();
    for (let index = 0; index < entry.nativePredicates.length; index++) {
      const value = entry.nativePredicates[index];
      if (typeof value !== "object" || value === null || Array.isArray(value))
        return undefined;
      const predicate = value as Record<string, unknown>;
      if (
        predicate.version !== 1 ||
        !["file", "directory", "entry", "optional-file"].includes(
          predicate.kind as string,
        ) ||
        typeof predicate.digest !== "string" ||
        !/^[0-9a-f]{64}$/.test(predicate.digest) ||
        typeof predicate.identityStable !== "boolean" ||
        !["cache", "watch"].includes(predicate.scope as string) ||
        (predicate.realpath !== null &&
          (typeof predicate.realpath !== "string" ||
            !(platform === "win32" ? path.win32 : path.posix).isAbsolute(
              predicate.realpath,
            ))) ||
        kinds.has(`${predicate.kind}:${predicate.scope}`)
      )
        return undefined;
      kinds.add(`${predicate.kind}:${predicate.scope}`);
      native.push({
        version: 1,
        kind: predicate.kind as
          | "file"
          | "directory"
          | "entry"
          | "optional-file",
        digest: predicate.digest,
        identityStable: predicate.identityStable,
        realpath: predicate.realpath as string | null,
        scope: predicate.scope as "cache" | "watch",
      });
    }
    observation.nativePredicates = native;
  }
  if (Object.prototype.hasOwnProperty.call(entry, "accessibleEntries")) {
    const accessible = entry.accessibleEntries;
    if (
      typeof accessible !== "object" ||
      accessible === null ||
      Array.isArray(accessible)
    ) {
      return undefined;
    }
    const lists = accessible as Record<string, unknown>;
    const directories = lists.directories;
    const files = lists.files;
    if (!Array.isArray(directories) || !Array.isArray(files)) {
      return undefined;
    }
    const normalized = {
      directories: [] as string[],
      files: [] as string[],
    };
    for (const [names, target] of [
      [directories, normalized.directories],
      [files, normalized.files],
    ] as const) {
      for (let index = 0; index < names.length; index++) {
        const name = names[index];
        if (typeof name !== "string") return undefined;
        target.push(name);
      }
    }
    observation.accessibleEntries = normalized;
  }
  if (Object.prototype.hasOwnProperty.call(entry, "directoryLinks")) {
    if (!Array.isArray(entry.directoryLinks)) return undefined;
    const links: string[] = [];
    for (const name of entry.directoryLinks) {
      if (typeof name !== "string" || name.length === 0) return undefined;
      links.push(name);
    }
    observation.directoryLinks = links;
  }
  if (Object.prototype.hasOwnProperty.call(entry, "fileExists")) {
    if (typeof entry.fileExists !== "boolean") return undefined;
    observation.fileExists = entry.fileExists;
  }
  if (Object.prototype.hasOwnProperty.call(entry, "directoryExists")) {
    if (typeof entry.directoryExists !== "boolean") return undefined;
    observation.directoryExists = entry.directoryExists;
  }
  if (Object.prototype.hasOwnProperty.call(entry, "stat")) {
    if (
      entry.stat !== "missing" &&
      entry.stat !== "file" &&
      entry.stat !== "directory"
    ) {
      return undefined;
    }
    observation.stat = entry.stat;
  }
  if (Object.prototype.hasOwnProperty.call(entry, "readFile")) {
    const read = entry.readFile;
    if (typeof read !== "object" || read === null || Array.isArray(read)) {
      return undefined;
    }
    const result = read as Record<string, unknown>;
    if (result.ok === false && result.hash === undefined) {
      observation.readFile = { ok: false };
    } else if (
      result.ok === true &&
      typeof result.hash === "string" &&
      /^[0-9a-f]{64}$/.test(result.hash) &&
      (result.manifestProjection === undefined ||
        typeof result.manifestProjection === "string")
    ) {
      observation.readFile =
        result.manifestProjection === undefined
          ? { hash: result.hash, ok: true }
          : {
              hash: result.hash,
              manifestProjection: result.manifestProjection,
              ok: true,
            };
    } else {
      return undefined;
    }
  }
  if (Object.prototype.hasOwnProperty.call(entry, "realpath")) {
    const realpath = entry.realpath;
    if (
      typeof realpath !== "object" ||
      realpath === null ||
      Array.isArray(realpath)
    ) {
      return undefined;
    }
    const result = realpath as Record<string, unknown>;
    if (result.ok === false && result.path === undefined) {
      observation.realpath = { ok: false };
    } else if (
      result.ok === true &&
      typeof result.path === "string" &&
      (platform === "win32" ? path.win32 : path.posix).isAbsolute(result.path)
    ) {
      observation.realpath = {
        ok: true,
        path: resolveFilesystemPath(result.path, platform),
      };
    } else {
      return undefined;
    }
  }
  return Object.keys(observation).length !== 0 &&
    graphInputObservationCompatible(observation)
    ? observation
    : undefined;
}
