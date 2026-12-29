import { Buffer } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  hostInputRealpath,
  observeConfigCandidate,
} from "ttsc/internal/config-input";
import { systemTempOutsideProject } from "ttsc/internal/system-temp";

import {
  type ConfigEnvironment,
  digestConfigEnvironment,
  normalizeConfigEnvironment,
} from "./configEnvironment";
import { pruneConfigCache } from "./pruneConfigCache";

/**
 * Plugin entries observed in a lint config file, normalized per file.
 *
 * @evidence contracts/common.md#principled-implementation Captures the resolved contributor namespace and absolute source directory of one config plugin declaration.
 * @evidence contracts/common.md#clear-and-simple-design Small value record shared between config discovery, caching and descriptor assembly.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Contains only normalized declaration fields with no ambient state.
 * @evidence contracts/common.md#meaningful-documentation Prose identifies normalized per-file plugin entry identity.
 */
export type ConfigPluginEntry = { namespace: string; source: string };

/**
 * One recorded input, in the shape the native host stores and validates.
 *
 * @evidence contracts/common.md#principled-implementation Carries path, kind, SHA-256 digest, physical realpath, stability and watch/cache scope matching Go cachedConfigEvaluation.
 * @evidence contracts/common.md#clear-and-simple-design One shared fingerprint representation aligns TS descriptor cache validation with Go sidecar validation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses explicit digests and realpaths rather than mtime guesses.
 * @evidence contracts/common.md#meaningful-documentation Field comments state probed-entry vs whole-directory freshness semantics.
 */
export type ConfigDependencyFingerprint = {
  digest: string;
  /**
   * The names a resolver probes in a directory, with the digest of each. They
   * alone decide whether such a directory still holds; without them its whole
   * listing does.
   */
  entries?: Record<string, string>;
  identityStable: boolean;
  kind: "directory" | "entry" | "file" | "optional-file";
  path: string;
  realpath: string | null;
  scope: "cache" | "watch";
};

/**
 * Cached plugin-entry evaluation with its observed dependency graph and
 * environment queries.
 *
 * @evidence contracts/common.md#principled-implementation Pairs normalized plugin entries with the complete dependency and environment proofs required to validate reuse.
 * @evidence contracts/common.md#clear-and-simple-design Single envelope type returned by cache reads and evaluation passes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never caches plugin entries without their dependency and environment proofs.
 * @evidence contracts/common.md#meaningful-documentation Prose states the three coupled members of a reusable config evaluation.
 */
export type ConfigPluginEvaluation = {
  dependencies: ConfigDependencyFingerprint[];
  entries: ConfigPluginEntry[];
  environment: ConfigEnvironment;
};

/**
 * Explicit directories reach the evaluator so it can report the error.
 *
 * @evidence contracts/common.md#principled-implementation Preserves the already-observed stat/hash/content of the selected config path so JSON configs and cache validation avoid redundant reads.
 * @evidence contracts/common.md#clear-and-simple-design Couples the selected path with its non-absent candidate observation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Carries real observed state rather than re-probing or assuming a regular file.
 * @evidence contracts/common.md#meaningful-documentation Prose explains why explicit directories are admitted to this variant.
 */
export type SelectedConfig = {
  file: string;
  observed:
    | {
        readonly kind: "directory";
        readonly hash: string;
        readonly realpath: string | null;
      }
    | {
        readonly kind: "file";
        readonly content?: Uint8Array;
        readonly hash?: string;
        readonly realpath: string | null;
      };
};

/**
 * Namespaces the on-disk config cache. It must equal the Go sidecar's
 * `configCacheVersion`, which reads the records `writeNativeConfigCache`
 * stores; bump both when the shape or evaluator semantics change.
 */
export const CONFIG_CACHE_VERSION = "v16";

/** The digest of an entry or an optional file that is not there. */
export const MISSING_DIGEST = createHash("sha256")
  .update("missing\0")
  .digest("hex");

/**
 * The exact paths one watched dependency makes inputs of the descriptor. A
 * directory contributes the names probed in it. One that counts whole has no
 * exact path, and the native host publishes it as a reload directory.
 *
 * @evidence contracts/common.md#principled-implementation Expands watched directory-entry probes into exact entry fingerprints while skipping cache-only dependencies.
 * @evidence contracts/common.md#clear-and-simple-design Pure projection from dependency fingerprints to host-input observations.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never invents paths for whole-directory watches.
 * @evidence contracts/common.md#meaningful-documentation Prose distinguishes probed directory names from whole-directory watches.
 */
export function dependencyObservations(
  dependency: ConfigDependencyFingerprint,
): ConfigDependencyFingerprint[] {
  if (dependency.scope !== "watch") return [];
  if (dependency.kind !== "directory") return [dependency];
  return Object.entries(dependency.entries ?? {}).map(([name, digest]) => ({
    digest,
    identityStable: dependency.identityStable,
    kind: "entry",
    path: path.join(dependency.path, name),
    realpath: null,
    scope: "watch",
  }));
}

/**
 * The exact paths that a watch takes from a record.
 *
 * @evidence contracts/common.md#principled-implementation Resolves every watched observation path produced by dependencyObservations.
 * @evidence contracts/common.md#clear-and-simple-design One-line composition over dependencyObservations.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Excludes cache-only entries by delegating to dependencyObservations.
 * @evidence contracts/common.md#meaningful-documentation Prose states the returned watched-path set.
 */
export function watchedPaths(
  dependencies: readonly ConfigDependencyFingerprint[],
): string[] {
  return dependencies
    .flatMap(dependencyObservations)
    .map((dependency) => path.resolve(dependency.path));
}

/**
 * Directory shared by this factory and the Go sidecar for cached lint configs.
 * The `kind` segment of the cache key separates the contributors stored here
 * from the evaluated config, which either side can store for the Go sidecar.
 *
 * @evidence contracts/common.md#principled-implementation Selects the system temp directory outside the project and rejects non-directory collisions at ttsc-lint-config-cache.
 * @evidence contracts/common.md#clear-and-simple-design Single path resolver shared across TS cache reads and writes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never writes inside the user project or follows a symlink replacing the cache directory.
 * @evidence contracts/common.md#meaningful-documentation Prose explains sharing with the Go sidecar and key namespacing.
 */
export function configCacheDir(
  configPath: string,
  resolutionRoot: string,
): string | undefined {
  try {
    const temporary = systemTempOutsideProject(path.dirname(configPath), [
      resolutionRoot,
    ]);
    const dir = path.join(temporary, "ttsc-lint-config-cache");
    const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
    return entry === undefined || entry.isDirectory() ? dir : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Content-addressed cache key for a lint config file. Mirrors the Go sidecar's
 * `configCacheKey`: a version tag, a namespace `kind`, the config's absolute
 * path, and its exact bytes.
 *
 * @evidence contracts/common.md#principled-implementation NUL-delimited SHA-256 of version, kind, resolved absolute path and raw bytes prevents collisions across namespaces or edited files.
 * @evidence contracts/common.md#clear-and-simple-design Matches Go configCacheKey byte-for-byte.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Hashes actual content bytes rather than mtimes or sizes.
 * @evidence contracts/common.md#meaningful-documentation Prose lists every hashed component and the Go parity invariant.
 */
export function configCacheKey(
  kind: string,
  configPath: string,
  content: Uint8Array,
): string {
  return createHash("sha256")
    .update(CONFIG_CACHE_VERSION)
    .update("\0")
    .update(kind)
    .update("\0")
    .update(path.resolve(configPath))
    .update("\0")
    .update(content)
    .digest("hex");
}

/**
 * Returns the cached plugin-entry list for `cacheKey`, or undefined on any miss
 * — a missing file, an unreadable file, a malformed evaluation envelope, or an
 * evaluation under other values of the variables it asked for. Every failure is
 * a soft miss: the caller re-evaluates.
 *
 * @evidence contracts/common.md#principled-implementation Validates envelope structure, dependency fingerprints and environment digest before returning a cached evaluation.
 * @evidence contracts/common.md#clear-and-simple-design Returns undefined on every corruption or environment mismatch so callers fall back cleanly to evaluation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never trusts unvalidated JSON or stale environment records.
 * @evidence contracts/common.md#meaningful-documentation Prose enumerates all soft-miss conditions.
 */
export function readConfigPluginCache(
  cacheKey: string,
  configPath: string,
  resolutionRoot: string,
  env: Readonly<Record<string, string | undefined>>,
): ConfigPluginEvaluation | undefined {
  const dir = configCacheDir(configPath, resolutionRoot);
  if (dir === undefined) return undefined;
  let body: string;
  try {
    body = fs.readFileSync(path.join(dir, `${cacheKey}.json`), "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      !Array.isArray((parsed as ConfigPluginEvaluation).entries) ||
      !Array.isArray((parsed as ConfigPluginEvaluation).dependencies)
    ) {
      return undefined;
    }
    const dependencies = normalizeConfigDependencyFingerprints(
      (parsed as ConfigPluginEvaluation).dependencies,
    );
    if (dependencies === undefined) return undefined;
    const record = (parsed as { environment?: { digest?: unknown } })
      .environment;
    const environment = normalizeConfigEnvironment(record);
    if (
      environment === undefined ||
      record?.digest !== digestConfigEnvironment(environment, env)
    )
      return undefined;
    return {
      dependencies,
      entries: (parsed as ConfigPluginEvaluation).entries,
      environment,
    };
  } catch {
    return undefined;
  }
}

/**
 * Stores an evaluated typed config under the key and in the shape the native
 * host reads (`cachedConfigEvaluation` in linthost/config.go), so that host
 * does not evaluate the same config again. A config that moved while it was
 * evaluated is left to the host.
 *
 * @evidence contracts/common.md#principled-implementation Re-observes the config and verifies all recorded dependencies are still current before publishing a cross-process cache entry.
 * @evidence contracts/common.md#clear-and-simple-design Shares one disk format with Go configEvaluations so a typed config evaluates once across descriptor and native host.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Skips publication whenever the entry moved or dependencies drifted during evaluation.
 * @evidence contracts/common.md#meaningful-documentation Prose explains native host sharing and moved-config refusal.
 */
export function writeNativeConfigCache(
  configPath: string,
  resolutionRoot: string,
  evaluation: {
    dependencies: readonly ConfigDependencyFingerprint[];
    environment: ConfigEnvironment;
    value: Record<string, unknown>;
  },
  env: Readonly<Record<string, string | undefined>>,
): void {
  // A typed base may have been read only by the isolated evaluator. Observe
  // it now so validation and the native key refer to the same bytes.
  const observed = observeConfigCandidate(configPath);
  if (
    observed.kind !== "file" ||
    observed.content === undefined ||
    !configDependenciesAreCurrent(evaluation.dependencies, {
      file: configPath,
      observed,
    })
  )
    return;
  writeConfigCache(
    configCacheKey("config-graph", configPath, observed.content),
    { ...evaluation, dependenciesTracked: true },
    configPath,
    resolutionRoot,
    env,
  );
}

/**
 * Writes `evaluation` to the config cache under `cacheKey`, with the answer
 * that `env` gives to its question about the environment. Best-effort: any
 * failure leaves the cache cold rather than aborting plugin discovery. The
 * temp-file + rename keeps a concurrent reader in a sibling `ttsc` process from
 * observing a half-written file.
 *
 * @evidence contracts/common.md#principled-implementation Publishes atomically via unique staging file + rename, re-verifies cache directory identity, and prunes expired files after writing.
 * @evidence contracts/common.md#clear-and-simple-design Single atomic writer used for both plugin-entry and native-graph cache records.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never fails compilation on cache IO errors and always unlinks orphaned temp files in finally.
 * @evidence contracts/common.md#meaningful-documentation Prose describes best-effort semantics, atomic rename and concurrent reader safety.
 */
export function writeConfigCache(
  cacheKey: string,
  evaluation: { environment: ConfigEnvironment; [member: string]: unknown },
  configPath: string,
  resolutionRoot: string,
  env: Readonly<Record<string, string | undefined>>,
): void {
  try {
    const dir = configCacheDir(configPath, resolutionRoot);
    if (dir === undefined) return;
    try {
      fs.mkdirSync(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (configCacheDir(configPath, resolutionRoot) !== dir) return;
    const { environment } = evaluation;
    const record = {
      ...evaluation,
      environment: {
        ...environment,
        digest: digestConfigEnvironment(environment, env),
      },
    };
    const tmp = path.join(
      dir,
      `${cacheKey}.${process.pid}.${randomUUID()}.tmp`,
    );
    try {
      fs.writeFileSync(tmp, JSON.stringify(record), "utf8");
      fs.renameSync(tmp, path.join(dir, `${cacheKey}.json`));
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // A successful rename already consumed the temporary path.
      }
    }
    pruneConfigCache(dir);
  } catch {
    // Cold cache on failure — the next invocation re-evaluates.
  }
}

/**
 * Validates and deduplicates raw dependency fingerprints into deterministic
 * code-unit path order, returning `undefined` on any malformed or conflicting
 * record.
 *
 * @evidence contracts/common.md#principled-implementation Rejects malformed kinds, non-absolute paths, non-hex digests and conflicting duplicates of one (kind, path) pair; preserves distinct kinds at the same lexical path.
 * @evidence contracts/common.md#clear-and-simple-design One validator guards both disk-cache reads and evaluator envelopes.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses locale-independent code-unit sorting rather than localeCompare.
 * @evidence contracts/common.md#meaningful-documentation Prose explains validation, deduplication and deterministic ordering.
 */
export function normalizeConfigDependencyFingerprints(
  value: unknown,
): ConfigDependencyFingerprint[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const dependencies = new Map<string, ConfigDependencyFingerprint>();
  for (const candidate of value) {
    if (
      candidate === null ||
      typeof candidate !== "object" ||
      typeof (candidate as ConfigDependencyFingerprint).path !== "string" ||
      typeof (candidate as ConfigDependencyFingerprint).digest !== "string" ||
      typeof (candidate as ConfigDependencyFingerprint).identityStable !==
        "boolean" ||
      ((candidate as ConfigDependencyFingerprint).realpath !== null &&
        (typeof (candidate as ConfigDependencyFingerprint).realpath !==
          "string" ||
          !path.isAbsolute(
            (candidate as ConfigDependencyFingerprint).realpath as string,
          ))) ||
      !["directory", "entry", "file", "optional-file"].includes(
        (candidate as ConfigDependencyFingerprint).kind,
      ) ||
      !isValidDependencyEntries(candidate as ConfigDependencyFingerprint) ||
      !["cache", "watch"].includes(
        (candidate as ConfigDependencyFingerprint).scope,
      )
    ) {
      return undefined;
    }
    const candidatePath = (candidate as ConfigDependencyFingerprint).path;
    const digest = (candidate as ConfigDependencyFingerprint).digest;
    const kind = (candidate as ConfigDependencyFingerprint).kind;
    const identityStable = (candidate as ConfigDependencyFingerprint)
      .identityStable;
    const realpath = (candidate as ConfigDependencyFingerprint).realpath;
    const scope = (candidate as ConfigDependencyFingerprint).scope;
    if (
      !path.isAbsolute(candidatePath) ||
      (digest !== "" && !/^[0-9a-f]{64}$/.test(digest))
    ) {
      return undefined;
    }
    const location = path.resolve(candidatePath);
    // The same lexical path can be both a traversed directory and an exact
    // file candidate. Those observations have different freshness contracts:
    // one fingerprints the listing, while the other fingerprints its entry
    // type. Preserve both, but still reject contradictory duplicates of one
    // kind.
    const key = kind + "\0" + location;
    const entries = (candidate as ConfigDependencyFingerprint).entries;
    const previous = dependencies.get(key);
    if (
      previous !== undefined &&
      (previous.digest !== digest ||
        previous.identityStable !== identityStable ||
        previous.kind !== kind ||
        previous.realpath !== realpath ||
        !equalDependencyEntries(previous.entries, entries) ||
        previous.scope !== scope)
    ) {
      return undefined;
    }
    dependencies.set(key, {
      digest,
      entries,
      identityStable,
      kind,
      path: location,
      realpath,
      scope,
    });
  }
  return [...dependencies.values()].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
}

/** Reports whether two optional directory-entry digest maps are identical. */
function equalDependencyEntries(
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    (name) => Object.hasOwn(right, name) && left[name] === right[name],
  );
}

/** Admits single names of one directory, each with a complete digest. */
function isValidDependencyEntries(
  dependency: ConfigDependencyFingerprint,
): boolean {
  const { entries, kind } = dependency;
  if (entries === undefined) return true;
  return (
    kind === "directory" &&
    entries !== null &&
    typeof entries === "object" &&
    Object.entries(entries).every(
      ([name, digest]) =>
        name !== "" &&
        name !== "." &&
        name !== ".." &&
        name === path.basename(name) &&
        typeof digest === "string" &&
        /^[0-9a-f]{64}$/.test(digest),
    )
  );
}

/**
 * A cache key already supplies a fresh observation of the entry. Require its
 * fingerprint in the graph and check every other dependency on disk. After an
 * evaluation the earlier discovery is stale, so check the entry afresh too.
 *
 * @evidence contracts/common.md#principled-implementation Verifies identity stability, realpath match and current content/directory/entry digest for every recorded dependency.
 * @evidence contracts/common.md#clear-and-simple-design Reuses the already-observed selected config bytes when validating a cache hit.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Any missing, moved, unstable or unreadable dependency returns false rather than guessing freshness.
 * @evidence contracts/common.md#meaningful-documentation Prose contrasts cached-entry validation with fresh post-evaluation checks.
 */
export function configDependenciesAreCurrent(
  dependencies: readonly ConfigDependencyFingerprint[],
  selected?: SelectedConfig,
): boolean {
  if (dependencies.length === 0) return false;
  let found = selected === undefined;
  const current = dependencies.every((dependency) => {
    if (!dependency.identityStable) return false;
    if (!/^[0-9a-f]{64}$/.test(dependency.digest)) return false;
    if (
      selected !== undefined &&
      dependency.kind === "file" &&
      dependency.path === selected.file
    ) {
      found = true;
      return (
        dependency.realpath === selected.observed.realpath &&
        dependency.digest === selected.observed.hash
      );
    }
    if (dependency.realpath !== safeHostInputRealpath(dependency.path))
      return false;
    if (dependency.entries !== undefined) {
      return Object.entries(dependency.entries).every(
        ([name, digest]) =>
          configEntryDigest(path.join(dependency.path, name)) === digest,
      );
    }
    try {
      if (dependency.kind === "file") {
        const observed = observeConfigCandidate(dependency.path);
        return (
          observed.kind === "file" &&
          observed.hash === dependency.digest &&
          observed.realpath === dependency.realpath
        );
      }
      const digest =
        dependency.kind === "directory"
          ? configDirectoryDigest(dependency.path)
          : dependency.kind === "entry"
            ? configEntryDigest(dependency.path)
            : configOptionalFileDigest(dependency.path);
      return digest === dependency.digest;
    } catch {
      return false;
    }
  });
  return current && found;
}

function safeHostInputRealpath(file: string): string | null {
  try {
    return hostInputRealpath(file);
  } catch {
    return null;
  }
}

/**
 * Computes the deterministic SHA-256 listing digest of a watched directory.
 *
 * Accepts `platform` (defaulting to `process.platform`) so both Windows string
 * entry handling and POSIX raw-buffer entry handling can be verified on every
 * OS.
 *
 * @evidence contracts/common.md#principled-implementation Encodes each directory entry's name, kind and link target in sorted byte order matching Go configDependencyDigest.
 * @evidence contracts/common.md#clear-and-simple-design Takes platform as a defaulted parameter rather than branching only on ambient process.platform.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unreadable link targets encode the shared "<unreadable>" sentinel rather than throwing.
 * @evidence contracts/common.md#meaningful-documentation Prose explains platform parameterization and Go parity.
 */
export function configDirectoryDigest(
  location: string,
  platform: string = process.platform,
): string {
  const entries: Buffer[] = [];
  if (platform === "win32") {
    for (const entry of fs.readdirSync(location, { withFileTypes: true })) {
      let target = Buffer.alloc(0);
      if (entry.isSymbolicLink()) {
        try {
          target = Buffer.from(
            fs.readlinkSync(path.join(location, entry.name)),
            "utf8",
          );
        } catch {
          target = Buffer.from("<unreadable>");
        }
      }
      entries.push(
        configDirectoryDigestRecord(Buffer.from(entry.name), entry, target),
      );
    }
  } else {
    for (const entry of fs.readdirSync(location, {
      encoding: "buffer",
      withFileTypes: true,
    })) {
      let target = Buffer.alloc(0);
      if (entry.isSymbolicLink()) {
        try {
          target = fs.readlinkSync(
            Buffer.concat([
              Buffer.from(location),
              Buffer.from(path.sep),
              entry.name,
            ]),
            { encoding: "buffer" },
          );
        } catch {
          target = Buffer.from("<unreadable>");
        }
      }
      entries.push(configDirectoryDigestRecord(entry.name, entry, target));
    }
  }
  entries.sort(Buffer.compare);
  const serialized = Buffer.concat(
    entries.flatMap((entry, index) =>
      index === 0 ? [entry] : [Buffer.from([0]), entry],
    ),
  );
  return createHash("sha256").update(serialized).digest("hex");
}

function configDirectoryDigestRecord(
  name: Buffer,
  entry: {
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  },
  target: Buffer,
): Buffer {
  const kind = entry.isDirectory()
    ? "directory"
    : entry.isFile()
      ? "file"
      : entry.isSymbolicLink()
        ? "symlink"
        : "other";
  return Buffer.concat([name, Buffer.from("\0" + kind + "\0"), target]);
}

/** The digests below reproduce the ones the loader script writes. */
function configOptionalFileDigest(location: string): string {
  const observed = observeConfigCandidate(location);
  if (observed.kind === "file" && observed.content !== undefined) {
    return createHash("sha256")
      .update("file\0")
      .update(observed.content)
      .digest("hex");
  }
  return MISSING_DIGEST;
}

/**
 * One path's own existence, kind and link target.
 *
 * @evidence contracts/common.md#principled-implementation Uses lstatSync and raw-buffer readlinkSync to fingerprint exact entry kind and link target without following symlinks.
 * @evidence contracts/common.md#clear-and-simple-design Matches the Go sidecar and loader script entry digest format byte-for-byte.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unreadable entries collapse to MISSING_DIGEST rather than throwing.
 * @evidence contracts/common.md#meaningful-documentation Prose identifies the fingerprinted properties of a directory entry.
 */
export function configEntryDigest(location: string): string {
  let entry: fs.Stats | undefined;
  try {
    entry = fs.lstatSync(location, { throwIfNoEntry: false });
  } catch {
    // An unreadable entry counts as missing.
  }
  if (entry === undefined) return MISSING_DIGEST;
  if (entry.isSymbolicLink()) {
    let target: Buffer;
    try {
      target = fs.readlinkSync(location, { encoding: "buffer" });
    } catch {
      target = Buffer.from("<unreadable>");
    }
    return createHash("sha256")
      .update("symlink\0")
      .update(target)
      .digest("hex");
  }
  const kind = entry.isDirectory()
    ? "directory"
    : entry.isFile()
      ? "file"
      : "other";
  return createHash("sha256")
    .update(kind + "\0")
    .digest("hex");
}
