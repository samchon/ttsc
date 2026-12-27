import fs from "node:fs";
import path from "node:path";

import { RuntimeFilesystem } from "../../launcher/internal/runtime/RuntimeFilesystem";
import { CapabilityResolutionFormat } from "./CapabilityResolutionFormat";
import type { ITtscCapabilityPluginSource } from "./ITtscCapabilityPluginSource";
import type { ITtscCapabilityResolutionEntry } from "./ITtscCapabilityResolutionEntry";
import { DiscoveryManifestProjection } from "./load/DiscoveryManifestProjection";
import { HostInputObservationPhase } from "./load/HostInputObservationPhase";
import { hashHostInputPaths } from "./load/hashHostInputPaths";
import { realpathHostInputPaths } from "./load/realpathHostInputPaths";
import { PluginBinaryUse } from "./source/PluginBinaryUse";
import { PluginContentIdentities } from "./source/PluginContentIdentities";
import { SourceBuildCacheLayout } from "./source/SourceBuildCacheLayout";
import { acquirePluginBuildLock } from "./source/acquirePluginBuildLock";
import { pluginSourceCacheConflict } from "./source/pluginSourceCacheConflict";
import { pluginSourceFilesSignature } from "./source/pluginSourceFilesSignature";
import { pluginSourceStateHolds } from "./source/pluginSourceStateHolds";
import type { processPluginBuildEnvironment } from "./source/processPluginBuildEnvironment";
import { recordCacheFileUse } from "./source/recordCacheFileUse";
import { releasePluginBuildLock } from "./source/releasePluginBuildLock";

/**
 * Read the recorded answer for a project, or `null` when there is none that is
 * still true.
 *
 * Fail-closed by construction: every path that cannot prove the entry — a
 * missing file, a parse failure, a format bump, a moved input, a plugin source
 * or build environment the binary was not keyed on, a binary that is gone —
 * returns `null`, and `null` means "walk the project properly". A cache that
 * guessed here would answer "no plugin declares this capability" for a project
 * that had just configured one, which is a wrong answer indistinguishable from
 * the correct answer for the common case.
 *
 * Proving a plugin source consults the process's environment observation;
 * `pluginSourceStateHolds` refreshes that observation on mismatch. A hit avoids
 * descriptor evaluation/discovery but still checks source/build state. Source
 * bytes can be skipped only when a recorded digest, matching signature and
 * fresh separability evidence are available; unavailable evidence also causes a
 * content read, even without a known metadata change. These sequential checks
 * rely on producer declarations and native metadata semantics. Each absolute
 * binary path must still name an ordinary file. Resolvers also reserve each
 * binary under its cache key so cooperating collectors preserve it while this
 * process uses the answer. External removal remains possible.
 *
 * @evidence contracts/common.md#principled-implementation Shape/version, both host-input snapshots, every plugin source's build state and binary presence must all hold before returning the recorded answer; any unproved premise yields null for real project discovery.
 * @evidence contracts/common.md#clear-and-simple-design One reader owns entry acceptance while shared format, source-build proof and input-observation helpers own their distinct identities.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An old executable's existence alone cannot prove current plugin behavior; malformed, raced or incompatible inputs cause normal discovery rather than guessed negative capability answers.
 * @evidence contracts/common.md#meaningful-documentation Native JSDoc explains fail-closed absence and which work a hit avoids versus still proves; private helpers explain metadata and bidirectional comparison premises, following the documentation skill's paragraph/tag separation.
 * @evidence contracts/portability.md#os-neutral-implementation Native fs and shared path/realpath observers preserve input spelling/physical projections and query binary presence. Metadata acceleration requires matching device-clock witnesses without inferring precision or case from an OS name; binary contents are not independently identified here.
 * @evidence contracts/performance.md#efficient-algorithms Full entry read/JSON/shape/map checks, host file hashes and realpaths precede source population/signature walks and binary presence queries. Signature reuse avoids source-content reads only under recorded digest/separation premises; other cases hash content, and mismatched state can refresh build environment. Delegated authority/root/executable observation, probe operations and path/key/numeric/record/file bytes contribute native work and transient storage.
 * @evidence contracts/performance.md#reuse-equivalent-work One project/version entry can answer every capability while its recorded hash/physical/source-build projections pass the sequential checks. Metadata acceleration assumes native write/stamp semantics and producer completeness; unavailable observations refuse reuse, without claiming atomic or complete-world identity.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Key acquisition pairs with release in finally. The reader keeps one reservation per distinct key until exit, including earlier keys if a later admission fails. Parsed entry data transfers to the caller. Usage refresh and transient clock-probe removal can fail. No byte ceiling applies.
 */
export function readCapabilityResolution(options: {
  /** Invocation directory included in the shared cache-entry identity. */
  cwd: string;

  /** Selected project config identity, as supplied to capability discovery. */
  tsconfig: string;

  /** Ttsc product version, paired with the cache format revision. */
  version: string;

  /** Environment selecting the cache root; ambient process env when omitted. */
  env?: NodeJS.ProcessEnv;

  /**
   * Record store of the project's plugin cache, which proves the runtime and
   * the plugin sources and SDK from metadata instead of their bytes (#1725).
   */
  identities?: PluginContentIdentities.Store;

  /**
   * Precomputed resolution-file path from
   * `CapabilityResolutionFormat.resolutionFile`, avoiding duplicate authority
   * key computation when the caller already computed it for the same inputs.
   */
  file?: string;

  /** A resolver returning executable paths must reserve each owned entry. */
  reserveBinaries?: boolean;

  /** Reader of the build environment, as `pluginSourceStateHolds` takes it. */
  readEnvironment?: typeof processPluginBuildEnvironment;
}): ITtscCapabilityResolutionEntry | null {
  const file =
    options.file ?? CapabilityResolutionFormat.resolutionFile(options);
  if (file === null) return null;
  let entry: ITtscCapabilityResolutionEntry;
  try {
    entry = JSON.parse(
      fs.readFileSync(file, "utf8"),
    ) as ITtscCapabilityResolutionEntry;
  } catch {
    return null;
  }
  if (
    !isEntry(entry) ||
    entry.version !== CapabilityResolutionFormat.formatVersion(options.version)
  )
    return null;
  const observationPhase = HostInputObservationPhase.create();
  HostInputObservationPhase.observeRecordedFiles(
    entry.hostInputRealpaths,
    entry.hostInputHashes,
    observationPhase,
  );
  const hashes = hashHostInputPaths(entry.hostInputs, observationPhase);
  for (const input of entry.hostInputs) {
    if (hashes[input] === entry.hostInputHashes[input]) continue;
    const projection = entry.discoveryManifestProjections?.[input];
    if (
      typeof hashes[input] !== "string" ||
      projection === undefined ||
      !DiscoveryManifestProjection.holds(input, projection)
    )
      return null;
  }
  const targets = realpathHostInputPaths(entry.hostInputs, observationPhase);
  for (const input of entry.hostInputs)
    if (targets[input] !== entry.hostInputRealpaths[input]) return null;
  // What each binary path was keyed on, proven by the build's own rule: a
  // module root, linked package, or contributor that moved, or another build
  // environment, names a binary the build would no longer produce, while the
  // old one still exists.
  const sources = Object.entries(entry.pluginSources);
  const directories = sources.map(([directory]) => directory);
  if (!CapabilityResolutionFormat.canRecord(file, directories)) return null;
  const evidence = sources.some(([, source]) => source.signature !== undefined)
    ? PluginContentIdentities.sourceEvidence(
        PluginContentIdentities.mintReference(path.dirname(file)),
      )
    : undefined;
  const projectRoot = path.resolve(options.cwd);
  for (const [directory, source] of sources)
    if (
      !pluginSourceProven(
        directory,
        source,
        evidence,
        projectRoot,
        options.readEnvironment,
      )
    )
      return null;
  try {
    const binaries = new Set(entry.plugins.map((plugin) => plugin.binary));
    if (options.reserveBinaries && binaries.size !== 0) {
      const root = path.join(
        path.dirname(path.dirname(file)),
        SourceBuildCacheLayout.PLUGIN_CACHE_DIRNAME,
      );
      if (
        !fs.lstatSync(root).isDirectory() ||
        pluginSourceCacheConflict([root], directories) !== undefined
      )
        return null;
      const physical = fs.realpathSync.native(root);
      for (const binary of binaries)
        if (!reserveBinary(binary, root, physical)) return null;
    } else
      for (const binary of binaries)
        if (!PluginBinaryUse.published(binary)) return null;
  } catch {
    return null;
  }
  if (CapabilityResolutionFormat.canRecord(file, directories))
    recordCacheFileUse(file);
  return entry;
}

/** A capability record can name only a key of its own plugin cache. */
function reserveBinary(
  binary: string,
  root: string,
  physical: string,
): boolean {
  const directory = path.dirname(binary);
  const key = path.basename(directory);
  const name = process.platform === "win32" ? "plugin.exe" : "plugin";
  if (
    !/^[0-9a-f]{32}$/.test(key) ||
    (binary !== path.join(root, key, name) &&
      binary !== path.join(physical, key, name))
  )
    return false;
  const admitted = (): boolean =>
    fs.lstatSync(directory).isDirectory() &&
    fs.realpathSync.native(directory) === path.join(physical, key) &&
    PluginBinaryUse.published(binary);
  if (!admitted()) return false;
  if (PluginBinaryUse.holds(directory)) return true;
  // Collection can win between validation and acquisition. Never recreate
  // an entry on this path or register a reader through a redirected key.
  const lock = `${directory}.lock`;
  const lease = acquirePluginBuildLock(lock);
  if (lease === null) return false;
  try {
    if (!admitted()) return false;
    PluginBinaryUse.retain(directory);
    return true;
  } finally {
    releasePluginBuildLock(lock, lease);
  }
}

/**
 * Whether a plugin source still holds its recorded state; unreadable is no.
 *
 * The recorded digest stands in for reading the files while their metadata
 * signature is the recorded one and every stamp is separable from a reference
 * minted now: after a clock rollback a write can land in a recorded stamp's
 * tick, which only a fresh reference rules out. The build environment is proven
 * either way.
 */
function pluginSourceProven(
  directory: string,
  source: ITtscCapabilityPluginSource,
  evidence:
    | ReturnType<typeof PluginContentIdentities.sourceEvidence>
    | undefined,
  projectRoot: string,
  readEnvironment: typeof processPluginBuildEnvironment | undefined,
): boolean {
  try {
    // The physical root itself can become a link to identical bytes (#3457).
    if (RuntimeFilesystem.realpathWitness(directory) !== directory)
      return false;
    const now =
      source.signature === undefined || evidence === undefined
        ? undefined
        : pluginSourceFilesSignature(directory, evidence);
    return pluginSourceStateHolds(
      directory,
      source.state,
      now !== undefined &&
        now.separable &&
        now.signature === source.signature &&
        source.digest !== undefined
        ? { projectRoot, readEnvironment, sourceDigest: source.digest }
        : { projectRoot, readEnvironment },
    );
  } catch {
    return false;
  }
}

/**
 * Check the writer's sorted, distinct input list against both maps before using
 * a target as a path. A file with reserved marker bytes has no current hash, so
 * two matching omissions must never count as a proof (#3384).
 */
function isEntry(value: unknown): value is ITtscCapabilityResolutionEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<ITtscCapabilityResolutionEntry>;
  const { hostInputs, hostInputHashes, hostInputRealpaths } = entry;
  return (
    typeof entry.version === "string" &&
    Array.isArray(hostInputs) &&
    hostInputs.length !== 0 &&
    isRecord(hostInputHashes) &&
    isRecord(hostInputRealpaths) &&
    Object.keys(hostInputHashes).length === hostInputs.length &&
    Object.keys(hostInputRealpaths).length === hostInputs.length &&
    hostInputs.every((input, index) => {
      if (
        typeof input !== "string" ||
        !path.isAbsolute(input) ||
        (index > 0 && input <= hostInputs[index - 1]!)
      )
        return false;
      const hash = hostInputHashes[input];
      const target = hostInputRealpaths[input];
      return (
        (hash === null ||
          (typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash))) &&
        (target === null ||
          (typeof target === "string" && path.isAbsolute(target)))
      );
    }) &&
    (entry.discoveryManifestProjections === undefined ||
      (isRecord(entry.discoveryManifestProjections) &&
        Object.entries(entry.discoveryManifestProjections).every(
          ([input, projection]) =>
            typeof hostInputHashes[input] === "string" &&
            typeof projection === "string",
        ))) &&
    isRecord(entry.pluginSources) &&
    Object.entries(entry.pluginSources).every(
      ([directory, source]) =>
        path.isAbsolute(directory) && isPluginSource(source),
    ) &&
    typeof entry.manifest === "string" &&
    (entry.projectContext === null ||
      typeof entry.projectContext === "string") &&
    Array.isArray(entry.plugins) &&
    entry.plugins.every(
      (plugin) =>
        typeof plugin === "object" &&
        plugin !== null &&
        typeof plugin.binary === "string" &&
        path.isAbsolute(plugin.binary) &&
        isRecord(plugin.capabilities) &&
        Object.values(plugin.capabilities).every(
          (flag) => typeof flag === "boolean",
        ),
    )
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a recorded plugin source has a state, and a digest with its signature
 * or neither.
 */
function isPluginSource(value: unknown): value is ITtscCapabilityPluginSource {
  if (!isRecord(value) || typeof value.state !== "string") return false;
  return value.digest === undefined && value.signature === undefined
    ? true
    : typeof value.digest === "string" && typeof value.signature === "string";
}
