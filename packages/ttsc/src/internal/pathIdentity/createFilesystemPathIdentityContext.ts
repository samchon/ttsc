import fs from "node:fs";
import path from "node:path";

import type { FilesystemPathIdentity } from "./FilesystemPathIdentity";
import type { FilesystemPathIdentityContext } from "./FilesystemPathIdentityContext";
import type { FilesystemPathIdentityOperations } from "./FilesystemPathIdentityOperations";
import { createCaseSensitivityObservations } from "./createCaseSensitivityObservations";
import { isFilesystemPathIdentityWithin } from "./isFilesystemPathIdentityWithin";
import { resolveFilesystemPath } from "./resolveFilesystemPath";

/**
 * Create one filesystem-identity resolver for a filesystem transaction.
 *
 * Successfully observed prefixes use their physical spelling. An unresolved
 * suffix preserves spelling under sensitive or unknown policy; observed
 * insensitivity permits ASCII case folding. In best-effort mode that suffix can
 * include unreadable existing entries, so it is not proof of absence.
 *
 * Cached observations agree for the same queried key, not an atomic view of the
 * whole filesystem. An unavailable read-only case probe reports unknown and
 * preserves unresolved suffix spelling; only observed insensitivity permits
 * folding.
 *
 * @evidence contracts/common.md#principled-implementation Successful realpath observations establish physical prefixes; unresolved segments fold only under observed insensitivity, while sensitive or unknown ancestors preserve spelling. Best-effort unavailability does not establish absence or complete alias resolution, and unknown policy is not replaced with an OS-default equivalence assumption.
 * @evidence contracts/common.md#clear-and-simple-design A transaction owns resolution and four memoized observation maps; native case probing, lexical normalization and key construction are separate helpers with one identity policy shared by all callers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Supported injected operations replace no foreign methods; strict unexpected realpath failures propagate. Best-effort realpath is explicit, while unavailable case evidence remains unknown rather than a fabricated OS-default capability.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain missing-suffix semantics, per-key rather than atomic consistency and unknown case evidence; helpers document native probing premises, with separate tag paragraphs.
 * @evidence contracts/portability.md#os-neutral-implementation Native realpath, alternate-name observations and read-only Windows fsutil obtain actual case evidence; native path APIs separate Windows and POSIX syntax. OS names select syntax or probe mechanisms, never an unmeasured directory policy.
 * @evidence contracts/performance.md#efficient-algorithms Resolve, lexicalKey and case queries normalize their input once before the shared identity lookup. On a miss, physical resolution visits missing ancestors and only rebuilds the path if it has an unresolved suffix. Lexical keys memoize each normalized directory prefix per transaction, so sibling paths fold only their basename instead of re-walking every ancestor segment. Lexical relations walk components. Default case probes enumerate uncapped immediate entries and inspect folded-name text until the first conclusive alternate. A rejected alternate is conclusive only when its original still exists. Darwin can walk same-device ancestors, while Windows can launch synchronous directory and volume queries. Work includes path and output lengths and native metadata and process costs.
 * @evidence contracts/performance.md#reuse-equivalent-work Each transaction memoizes resolved paths, lexical key prefixes, realpath success or permitted-unavailable observations and case answers by their native keys, and a path that is its own real path also answers the folders above it; repeated questions reuse observations only within that unit of work, not across later filesystem generations. Best-effort cached unavailability is not an absence certificate.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Context-owned maps grow with queried paths and visited ancestors without internal eviction; reclamation requires the caller to release references to the context and its returned methods. Entry snapshots, decoded query text and synchronous fsutil results are transient rather than retained observers; no descriptor or child handle is held between completed observations. A Windows query supplies no explicit timeout, so active synchronous work has no deadline here. This boundary imposes no query-population quota or explicit dispose operation.
 */
export function createFilesystemPathIdentityContext(
  operations: Partial<FilesystemPathIdentityOperations> = {},
): FilesystemPathIdentityContext {
  const identities = new Map<string, CachedIdentity>();
  const lexicalKeys = new Map<string, string>();
  const realpaths = new Map<string, CachedRealpath>();
  const sensitivities = new Map<string, boolean | undefined>();
  const platform = operations.platform ?? process.platform;
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const throwOnRealpathError = operations.throwOnRealpathError ?? true;
  const realpath = operations.realpath ?? physicalRealpath;
  const lstat = operations.lstat ?? fs.lstatSync;
  const readdir = operations.readdir ?? fs.readdirSync;
  const caseSensitive =
    operations.caseSensitive ??
    createCaseSensitivityObservations({ lstat, platform, readdir, realpath });

  const resolveNormalized = (normalized: string): CachedIdentity => {
    const cached = identities.get(normalized);
    if (cached !== undefined) return cached;
    let existing = normalized;
    const missing: string[] = [];
    while (true) {
      const physical = cachedRealpath(
        realpaths,
        realpath,
        existing,
        platform,
        throwOnRealpathError,
      );
      if (physical !== undefined) {
        // cachedRealpath already normalized the observed prefix.
        let canonical = physical;
        if (missing.length !== 0) {
          missing.reverse();
          const sensitive = cachedCaseSensitivity(
            sensitivities,
            caseSensitive,
            physical,
          );
          const suffix =
            sensitive === false ? missing.map(foldAsciiCase) : missing;
          canonical = pathApi.resolve(physical, ...suffix);
        }
        const entry = {
          ancestor: physical,
          identity: {
            key: filesystemPathIdentityKey(canonical, platform),
            path: canonical,
          },
        };
        identities.set(normalized, entry);
        return entry;
      }
      const parent = pathApi.dirname(existing);
      if (parent === existing) {
        const sensitive = cachedCaseSensitivity(
          sensitivities,
          caseSensitive,
          existing,
        );
        const entry = {
          ancestor: normalized,
          identity: {
            key: filesystemPathIdentityKey(
              sensitive === false ? foldAsciiCase(normalized) : normalized,
              platform,
            ),
            path: normalized,
          },
        };
        identities.set(normalized, entry);
        return entry;
      }
      missing.push(pathApi.basename(existing));
      existing = parent;
    }
  };

  const resolve = (location: string): FilesystemPathIdentity =>
    resolveNormalized(resolveFilesystemPath(location, platform)).identity;

  const directoryCaseSensitive = (directory: string): boolean | undefined => {
    const { ancestor } = resolveNormalized(
      resolveFilesystemPath(directory, platform),
    );
    return cachedCaseSensitivity(sensitivities, caseSensitive, ancestor);
  };

  const lexicalParts = (
    location: string,
  ): { root: string; segments: string[] } => {
    const normalized = resolveFilesystemPath(location, platform);
    const root = pathApi.parse(normalized).root;
    return {
      root,
      segments: normalized
        .slice(root.length)
        .split(pathApi.sep)
        .filter(Boolean),
    };
  };

  // These candidates guide observation routing, not equality or cache proof.
  const lexicalRelation = (
    root: string,
    candidate: string,
    within: boolean,
  ): boolean => {
    const parent = lexicalParts(root);
    const child = lexicalParts(candidate);
    if (
      filesystemPathIdentityKey(parent.root, platform) !==
        filesystemPathIdentityKey(child.root, platform) ||
      (within
        ? parent.segments.length > child.segments.length
        : parent.segments.length !== child.segments.length)
    )
      return false;
    let directory = parent.root;
    for (let index = 0; index < parent.segments.length; index++) {
      const expected = parent.segments[index]!;
      const actual = child.segments[index]!;
      if (expected !== actual) {
        // Native Unicode case and normalization tables are not represented by
        // the ASCII probe. Keep such spellings eligible rather than inventing
        // a Unicode equivalence relation that could lose a watcher event.
        if (/^[\x00-\x7f]*$/.test(expected) && /^[\x00-\x7f]*$/.test(actual)) {
          if (
            directoryCaseSensitive(directory) === true ||
            foldAsciiCase(expected) !== foldAsciiCase(actual)
          )
            return false;
        }
      }
      directory = pathApi.join(directory, expected);
    }
    return true;
  };

  const lexicalKeyNormalized = (normalized: string): string => {
    const cached = lexicalKeys.get(normalized);
    if (cached !== undefined) return cached;
    const parent = pathApi.dirname(normalized);
    let key: string;
    if (parent === normalized) {
      key = filesystemPathIdentityKey(normalized, platform);
    } else {
      const base = pathApi.basename(normalized);
      // The deepest folder is asked first, since its real path can answer the
      // folders above it.
      const segment =
        directoryCaseSensitive(parent) === false ? foldAsciiCase(base) : base;
      const parentKey = lexicalKeyNormalized(parent);
      key = parentKey.endsWith(pathApi.sep)
        ? parentKey + segment
        : parentKey + pathApi.sep + segment;
    }
    lexicalKeys.set(normalized, key);
    return key;
  };

  return {
    platform,
    caseSensitive: directoryCaseSensitive,
    isWithin: (root, candidate) =>
      isFilesystemPathIdentityWithin(
        resolve(root).key,
        resolve(candidate).key,
        platform,
      ),
    lexicalKey: (location) =>
      lexicalKeyNormalized(resolveFilesystemPath(location, platform)),
    lexicalMatches: (left, right) => lexicalRelation(left, right, false),
    lexicalIsWithin: (root, candidate) =>
      lexicalRelation(root, candidate, true),
    resolve,
  };
}

type CachedIdentity = {
  ancestor: string;
  identity: FilesystemPathIdentity;
};

type CachedRealpath =
  | {
      found: false;
    }
  | {
      found: true;
      path: string;
    };

function cachedRealpath(
  cache: Map<string, CachedRealpath>,
  realpath: (location: string) => string,
  location: string,
  platform: NodeJS.Platform,
  throwOnRealpathError: boolean,
): string | undefined {
  const cached = cache.get(location);
  if (cached !== undefined) return cached.found ? cached.path : undefined;
  try {
    const physical = resolveFilesystemPath(realpath(location), platform);
    cache.set(location, { found: true, path: physical });
    // A path that is its own real path has no link in it, so every folder above
    // it is its own too (#2824). The owner of another `realpath` may record what
    // it is asked, so it hears every question.
    if (physical === location && realpath === physicalRealpath) {
      const { dirname } = platform === "win32" ? path.win32 : path.posix;
      for (
        let folder = dirname(location);
        !cache.has(folder);
        folder = dirname(folder)
      )
        cache.set(folder, { found: true, path: folder });
    }
    return physical;
  } catch (error) {
    if (throwOnRealpathError && isMissingFilesystemEntry(error) === false) {
      throw error;
    }
    cache.set(location, { found: false });
    return undefined;
  }
}

function cachedCaseSensitivity(
  cache: Map<string, boolean | undefined>,
  caseSensitive: (directory: string) => boolean | undefined,
  directory: string,
): boolean | undefined {
  if (cache.has(directory)) return cache.get(directory);
  const sensitive = caseSensitive(directory);
  cache.set(directory, sensitive);
  return sensitive;
}

function physicalRealpath(location: string): string {
  return fs.realpathSync.native?.(location) ?? fs.realpathSync(location);
}

function filesystemPathIdentityKey(
  location: string,
  platform: NodeJS.Platform,
): string {
  if (platform !== "win32") return location;
  const root = path.win32.parse(location).root;
  return `${root.toLowerCase()}${location.slice(root.length)}`;
}

/** ASCII folding is the case equivalence observed by the read-only probes. */
function foldAsciiCase(value: string): string {
  return value.replace(/[A-Z]/g, (character) => character.toLowerCase());
}

function isMissingFilesystemEntry(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}
