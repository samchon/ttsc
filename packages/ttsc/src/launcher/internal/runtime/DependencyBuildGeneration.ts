import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../compiler/internal/build/RuntimeEmitBundle";
import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import type { OwningModuleOptions } from "./OwningModuleOptions";
import { RuntimeFilesystem } from "./RuntimeFilesystem";
import type { RuntimeProjectMarker } from "./RuntimeProjectMarker";

/**
 * Generations of the ttsx dependency cache: immutable emit directories and the
 * marker that publishes one of them.
 *
 * Under cooperative cache ownership and noncolliding generation ids, a build
 * writes a fresh `gen-<id>` directory before swapping the marker. Successful
 * publication pairs one marker with that build's emit; immutable generation
 * retention and stable native layout remain caller premises, not a guarantee
 * against external deletion, mutation or crash durability failure.
 *
 * @evidence contracts/common.md#principled-implementation Fresh generation directories and a generation-bearing marker bind one successful publication to its build under cooperative ownership and noncolliding ids, avoiding in-place reader generation replacement under those premises.
 * @evidence contracts/common.md#clear-and-simple-design The namespace groups the built-project record, marker representation and generation filesystem helpers around one publication concern.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Generation identity and real emit presence replace in-place shared writes; no consumer name or expected output certifies a completed build.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish publication from immutable-retention and native-layout premises; record members explain source-root context, output records and format options without property tags.
 * @evidence contracts/portability.md#os-neutral-implementation Native path joins and fs queries preserve host paths.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms This namespace defines publication helpers and records; algorithm choices belong to its individual operations and the producer.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This grouping owns no build-request cache; the generation marker and build coordinator determine when completed emit can be shared.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The namespace retains no historical generation index; the dependency container owner reclaims emitted directories.
 */
export namespace DependencyBuildGeneration {
  /**
   * One built dependency project, as the runtime serves files from it.
   *
   * @evidence contracts/common.md#principled-implementation Emit directory, producer output-to-source observations, source-root context and format pair represent one built generation; the structural record is not a completion certificate and the output list alone cannot reconstruct program membership.
   * @evidence contracts/common.md#clear-and-simple-design Required members represent a usable build result without mixing completion-marker identity or acquisition state into serving metadata.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Explicit output ownership and owning format options avoid guessing a compiled file from its basename or authored syntax.
   * @evidence contracts/common.md#meaningful-documentation The native purpose and spaced member comments distinguish generation location, best-effort source-root identity, output spelling and format selection without authenticating supplied fields.
   * @evidence contracts/portability.md#os-neutral-implementation emitDir and rootDir are native filesystem paths; root resolution may retain best-effort spelling on observation failure. Outputs are relative records, while emittedSources and refusal records use producer native output keys; the output index owns their conversion and membership checks.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms This build-result interface chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The data record carries identity inputs but does not coordinate build requests or establish invalidation by itself.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The record does not independently own the generation directory's lifetime.
   */
  export interface BuiltProject {
    /** The generation directory holding the project's emitted JavaScript. */
    emitDir: string;

    /** True only for an admitted private runtime output bundle. */
    bundledOutputs?: true;

    /**
     * Source-root context, physically resolved when observable, with
     * best-effort fallback spelling.
     */
    rootDir: string;

    /** The build's record of its outputs, relative to `emitDir`. */
    outputs: readonly string[];

    /** Actual absolute output-to-source observations from this compiler emit. */
    emittedSources: Readonly<Record<string, readonly string[]>>;

    /** Optional byte observations for compiler-owned JSON project markers. */
    emittedProjectMarkers?: RuntimeProjectMarker.Proofs;

    /** Actual producer proof refusals, retained solely for diagnostics. */
    emittedSourceProofFailures?: Readonly<Record<string, string>>;

    /** The project's `module`, deciding each file's format. */
    moduleOptions: OwningModuleOptions;
  }

  /**
   * On-disk completion marker for a built dependency, shared across processes.
   *
   * `generation` names the exact immutable emit directory this marker describes
   * (`<cacheDir>/gen-<generation>`). The producer writes the marker after emit
   * presence and provenance checks, using a same-directory temporary file and
   * rename. Successful replacement publishes one whole marker under supported
   * native rename semantics; retained immutable generations and stable layout
   * remain cooperative premises. Parsing this structural record alone does not
   * prove current artifact presence, compiler success or crash durability.
   *
   * @evidence contracts/common.md#principled-implementation The generation names the immutable directory described by format and actual emit provenance; optional historical fields remain decodable but the current reader rejects their absence rather than inventing program membership from output names.
   * @evidence contracts/common.md#clear-and-simple-design One completion record contains publication identity and serving metadata, leaving pid ownership and lock state to their separate records.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The marker binds a real completed generation rather than pairing old metadata with whatever mutable directory currently exists.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish successful marker publication from artifact retention and completion authentication, and separately document historical-field absence without member acknowledgments.
   * @evidence contracts/portability.md#os-neutral-implementation The marker carries native source-root spelling, producer native output keys and relative output names. Root resolution can fall back to best-effort spelling; hexadecimal generation basenames are joined by the reader, while native marker replacement and artifact validation belong to producer and consumer.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms This serialized metadata interface defines values rather than a computation strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A record names one publication; the reader and build coordinator establish when other requests may reuse it.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Completion metadata does not independently acquire or release the generation directory.
   */
  export interface DependencyCacheMeta {
    /** The 128-bit hex id of the published generation directory. */
    generation: string;

    /** True only for an admitted private runtime output bundle. */
    bundledOutputs?: true;

    /**
     * Source-root context with physical resolution when observable and
     * best-effort fallback otherwise.
     */
    rootDir: string;

    /**
     * The project's emit-format options. Always written; a marker without it
     * predates the field and is rebuilt rather than guessed.
     */
    moduleOptions?: OwningModuleOptions;

    /**
     * The build's record of the JavaScript it emitted, relative to the
     * generation directory. Always written; a marker without it predates the
     * field and is rebuilt. Actual source ownership additionally requires
     * emittedSources from the compiler's completed write observations.
     */
    outputs?: readonly string[];

    /** Actual emit provenance; historical absence requires a fresh build. */
    emittedSources?: Readonly<Record<string, readonly string[]>>;

    /** Optional byte observations published with a managed generation. */
    emittedProjectMarkers?: RuntimeProjectMarker.Proofs;

    /** Optional refusal context from this generation, without ownership proof. */
    emittedSourceProofFailures?: Readonly<Record<string, string>>;
  }

  /**
   * The immutable emit directory of one build generation under `cacheDir`.
   * Callers supply a generated or validated generation identifier.
   *
   * @evidence contracts/common.md#principled-implementation Prefixing a validated hex generation with gen- maps one publication identity to its immutable directory beneath the owning cache.
   * @evidence contracts/common.md#clear-and-simple-design One path constructor keeps the writer and reader's generation layout identical.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The layout follows the generation protocol and does not special-case a project or expected emit location.
   * @evidence contracts/common.md#meaningful-documentation Native prose states immutable location and the caller's identifier-validation responsibility.
   * @evidence contracts/portability.md#os-neutral-implementation path.join constructs the host-native child path; generation hex contains no native separator or drive syntax.
   * @evidence contracts/performance.md#efficient-algorithms Joining two path components costs their character lengths without filesystem traversal.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work This deterministic spelling helper owns no request coordinator or completed build cache.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned path acquires no directory or handle.
   */
  export function dependencyGenerationDir(
    cacheDir: string,
    generation: string,
  ): string {
    return path.join(cacheDir, `gen-${generation}`);
  }

  /**
   * A fresh random 128-bit build-generation identifier, encoded as lowercase
   * hex.
   *
   * @evidence contracts/common.md#principled-implementation Sixteen cryptographically random bytes supply a probabilistically distinct generation identity compatible with the lock and emit basename validators.
   * @evidence contracts/common.md#clear-and-simple-design One generator supplies the same fixed representation to build publication and lock fencing.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Random generation identity avoids recycled pid or fixture-derived identity substitutions.
   * @evidence contracts/common.md#meaningful-documentation Native prose states randomness, bit width and lowercase hex encoding without claiming guaranteed uniqueness.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This fixed byte-to-hex calculation carries no native filesystem or process representation.
   *
   * @evidence contracts/performance.md#efficient-algorithms One 16-byte native cryptographic draw and hex encoding have fixed output size; native entropy latency or failure is not bounded by that byte count. No generation history is scanned.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every acquisition needs a new identity; reusing a prior draw would violate the generation premise.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The call returns a small identifier and retains no random buffer or native handle.
   */
  export function newDependencyGeneration(): string {
    return crypto.randomBytes(16).toString("hex");
  }

  /**
   * True for a well-formed lowercase 128-bit hex build generation. This
   * validates representation, not ownership or publication completion.
   *
   * @evidence contracts/common.md#principled-implementation A string guard and anchored 32-hex pattern enforce the generation representation before an untrusted marker becomes a directory component.
   * @evidence contracts/common.md#clear-and-simple-design One type predicate shares exact syntax between marker reads and retirement without conflating syntax with ownership.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The validator recognizes the protocol grammar rather than known generation values or fixture identifiers.
   * @evidence contracts/common.md#meaningful-documentation Native prose states lowercase width and the limits of representation validation.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Hex grammar is platform-independent and performs no native path or process operation.
   *
   * @evidence contracts/performance.md#efficient-algorithms The anchored bounded repetition examines at most the fixed accepted width plus rejection boundary, with no unbounded backtracking.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A fixed-size syntax predicate supplies no expensive equivalent-request coordinator.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The predicate retains no input history or resource.
   */
  export function isDependencyGeneration(value: unknown): value is string {
    return typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
  }

  /**
   * Capture the physical source and its current bytes for a single-root build.
   * An unreadable file cannot select a cached result (#3497).
   *
   * @evidence contracts/common.md#principled-implementation The source and digest address the build. The stability check binds a later publication or failure to that input.
   * @evidence contracts/common.md#clear-and-simple-design One capture supplies both the cache key component and the predicate for admitting results.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Native read errors propagate before lookup. A missing file cannot reuse a successful empty-file build.
   * @evidence contracts/common.md#meaningful-documentation The comment identifies the input scope and failure policy.
   * @evidence contracts/portability.md#os-neutral-implementation The caller supplies the physical filename. RuntimeFilesystem owns native regular-file observations.
   * @evidence contracts/performance.md#efficient-algorithms One guarded source read and one digest cost the source byte length.
   * @evidence contracts/performance.md#reuse-equivalent-work A later import can follow a rewrite. A single request shares its initial bytes with the publication check.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The check retains one uncapped source buffer through admission. Neither the marker nor the build memo receives the buffer.
   */
  export function captureRoot(source: string) {
    const input = RuntimeFilesystem.captureSource(source);
    const digest = crypto
      .createHash("sha256")
      .update(input.bytes)
      .digest("hex");
    return { source, identity: `${source}\0${digest}`, held: input.held };
  }

  /**
   * Publish the completion marker by renaming a temporary file in the same
   * directory onto `metaPath`. The producer checks the emit and provenance
   * first. A failed rename triggers cleanup. Readers rely on a stable layout
   * and immutable generations. No fsync establishes crash durability.
   *
   * A single-root publication checks the source again before rename. A mismatch
   * discards the staged marker and leaves the previous one intact.
   *
   * @evidence contracts/common.md#principled-implementation Single-root publication must still match the selected input before native rename. Mismatch leaves the old marker in place.
   * @evidence contracts/common.md#clear-and-simple-design One operation stages and publishes both project and single-root markers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only a complete serialized record can replace the marker. A failed write cannot authorize reuse.
   * @evidence contracts/common.md#meaningful-documentation Native prose specifies publication order, cleanup and durability limits.
   * @evidence contracts/portability.md#os-neutral-implementation The staging path shares the destination directory. Native errors propagate.
   * @evidence contracts/performance.md#efficient-algorithms Serialize one marker and write its bytes once. A selected root requires a final metadata and content check. Native rename latency is external.
   * @evidence contracts/performance.md#reuse-equivalent-work Project publications have no root observation. A single-root result checks the same capture that supplied the cache key.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Marker text is call-local. The writer attempts to remove failed staging files and reports cleanup failures.
   */
  export function publish(
    metaPath: string,
    meta: DependencyCacheMeta,
    root?: ReturnType<typeof captureRoot>,
  ): void {
    const tmp = `${metaPath}.${process.pid}.${Date.now()}.${crypto
      .randomBytes(6)
      .toString("hex")}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(meta), "utf8");
      if (root !== undefined && !root.held())
        throw new Error(`ttsx: source changed during build: ${root.source}`);
      fs.renameSync(tmp, metaPath);
    } catch (error) {
      throwAfterFailedArtifactCleanup(error, tmp, false);
    }
  }

  /**
   * Remove only the artifact owned by the failed publication. Preserve its
   * original failure and report a cleanup error alongside it.
   *
   * @evidence contracts/common.md#principled-implementation A cleanup failure reports both causes and retains the build error as the cause.
   * @evidence contracts/common.md#clear-and-simple-design Marker and generation cleanup share one error path.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed removal never hides the publication failure.
   * @evidence contracts/common.md#meaningful-documentation The caller owns the artifact and selects directory or file removal.
   * @evidence contracts/portability.md#os-neutral-implementation Native removal follows the supplied path without host-specific error assumptions.
   * @evidence contracts/performance.md#efficient-algorithms A failed generation requires removing its tree. A failed marker requires one file removal.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each failed publication has a distinct private artifact.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Removal is synchronous and retains no handle. A failed cleanup may leave storage behind.
   */
  export function throwAfterFailedArtifactCleanup(
    error: unknown,
    location: string,
    recursive: boolean,
  ): never {
    try {
      fs.rmSync(location, { force: true, recursive });
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `ttsx: publication failed and its private artifact could not be removed: ${location}`,
        { cause: error },
      );
    }
    throw error;
  }

  function isScript(name: string): boolean {
    return /\.[cm]?js$/i.test(name);
  }

  /**
   * True when a physical tree or explicitly selected valid bundle holds emitted
   * JavaScript. A marker also supplies its native relative names and absolute
   * writer paths. All must belong to this generation (#3496). A missing or
   * unreadable alias may throw. The reader treats that as a miss.
   *
   * @evidence contracts/common.md#principled-implementation A producer needs a real script. Marker reuse also requires the listed scripts and the recorded writer paths to agree with this generation. Empty owner records remain distinct from missing files.
   * @evidence contracts/common.md#clear-and-simple-design One presence predicate selects physical traversal or explicit bundle inventory; the separate build record owns source associations.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unmarked generation never interprets a reserved filename as a bundle; marked missing or damaged storage cannot establish output presence.
   * @evidence contracts/common.md#meaningful-documentation Native prose defines JavaScript presence at any depth; the completion reader separately documents why presence alone does not establish ownership.
   * @evidence contracts/portability.md#os-neutral-implementation Native directory entries and separators give the relative names. Alternate physical spellings require a realpath witness. A bundle resolves parent aliases without opening virtual leaves.
   * @evidence contracts/performance.md#efficient-algorithms A producer stops at the first script. A reader checks each writer once and resolves aliases on demand. The physical walk visits at most the whole tree and stops at the last listed script. After whole admission, the bundle answers one range lookup per name without sorting.
   *
   * @evidence contracts/performance.md#reuse-equivalent-work The marker supplies its name set once. The bundle memo reuses a fully admitted index for unchanged storage. The physical walk observes current entries because the producer can still be writing before publication.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A physical walk holds directory entries along its active path, with no independent depth cap or retained handle. The caller owns the marker set. The bundle memo retains one validated index per physical root until release.
   */
  export function emittedAnything(
    directory: string,
    bundledOutputs = false,
    recorded?: {
      names: ReadonlySet<string>;
      writers: Readonly<Record<string, readonly string[]>>;
    },
  ): boolean {
    const bundle = bundledOutputs
      ? RuntimeEmitBundle.shared(directory)
      : undefined;
    if (bundledOutputs && bundle === undefined) return false;
    if (recorded === undefined)
      return bundle === undefined
        ? containsFile(directory, isScript)
        : bundle.someOutput(isScript);

    const { names, writers } = recorded;
    // The compiler also records copied project markers. They belong to
    // this generation, but are absent from the JavaScript list.
    const accepts = (name: string): boolean =>
      names.has(name) ||
      (!RuntimeEmitBundle.isScript(name) &&
        RuntimeEmitBundle.safeRelative(name));
    const prefix = path.resolve(directory) + path.sep;
    let physical: string | undefined;
    for (const output in writers) {
      if (!Object.hasOwn(writers, output)) continue;
      if (bundle !== undefined) {
        const located = bundle.locate(output);
        if (located === null || !accepts(located[1])) return false;
        continue;
      }
      if (output.startsWith(prefix) && accepts(output.slice(prefix.length)))
        continue;
      // Only an alternate spelling needs a native identity check.
      physical ??= nativeRealpath(directory) + path.sep;
      const file = nativeRealpath(path.resolve(output));
      if (!file.startsWith(physical) || !accepts(file.slice(physical.length)))
        return false;
    }
    let found = false;
    if (bundle !== undefined) {
      for (const name of names) {
        if (!bundle.hasOutput(name)) return false;
        found ||= isScript(name);
      }
      return found;
    }
    // Directory entries are unique within a nonfollowing walk. Count
    // their matches without opening every output or copying the set.
    let remaining = names.size;
    return containsFile(directory, (name) => {
      if (!names.has(name)) return false;
      found ||= isScript(name);
      return --remaining === 0 && found;
    });
  }

  function containsFile(
    directory: string,
    matches: (name: string) => boolean,
    prefix = "",
  ): boolean {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      const name = prefix + entry.name;
      if (entry.isDirectory()) {
        const child = path.join(directory, entry.name);
        if (containsFile(child, matches, name + path.sep)) return true;
      } else if (entry.isFile() && matches(name)) {
        return true;
      }
    }
    return false;
  }
}
