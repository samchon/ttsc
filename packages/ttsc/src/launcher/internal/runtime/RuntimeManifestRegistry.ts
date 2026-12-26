import fs from "node:fs";
import path from "node:path";

import { EmitOwnershipIndex } from "../../../compiler/internal/EmitOwnershipIndex";
import { realPath } from "../../../internal/pathIdentity/realPath";
import { RuntimeEmitProvenance } from "./RuntimeEmitProvenance";
import type { RuntimeManifest } from "./RuntimeManifest";

/**
 * Every checked entry emit this runtime may serve from, and the lookup that
 * decides which of them owns a source file.
 *
 * A direct ttsx child inherits one manifest through `TTSX_RUNTIME_MANIFEST`;
 * `ttsc/register` adds one per root it prepares. The inherited manifest is read
 * lazily within this registry module instance. Successful or ordinary absent
 * decoding is memoized; recognizable invalid-provenance errors are not cached
 * and a later call repeats the read.
 *
 * An inherited manifest without actual emit provenance cannot be recovered from
 * this process's unknown preparation inputs and is rejected explicitly. The
 * child freezes its parsed ownership lists in place. Registered callback
 * results are copied on admission so later caller mutation cannot replace the
 * build metadata behind an ownership index.
 *
 * @evidence contracts/common.md#principled-implementation Inherited and registered manifests preserve preparation order; ownership indexes use actual compiler output-to-source observations, and an inherited build without valid provenance is rejected instead of inventing ownership from filenames.
 * @evidence contracts/common.md#clear-and-simple-design One registry owns admission snapshots, environment decoding and build-to-source lookup; each manifest delegates output identity to EmitOwnershipIndex instead of duplicating reverse mapping in hooks.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Ownership follows recorded builds and filesystem identity, not basename guesses or a fallback to unchecked source execution.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain inherited versus discovered roots, caller-independent admission, lookup precedence and immutable-build index reuse; members remain separately documented without property tags.
 * @evidence contracts/portability.md#os-neutral-implementation Native fs reads and the shared real-path resolver feed EmitOwnershipIndex's filesystem identity boundary; protocol output separators remain manifest data rather than native case assumptions.
 * @evidence contracts/performance.md#efficient-algorithms Both paths validate outputs and provenance and filter diagnostic strings. Only registration copies ownership collections. Inherited JSON has no size cap. Lookup scans manifests and builds each index on first use. Rejected provenance can repeat decoding.
 * @evidence contracts/performance.md#reuse-equivalent-work Each admitted build has an owned frozen metadata snapshot and one WeakMap index; the ordered manifest view is shared until another admission invalidates it, while newly prepared roots receive distinct snapshots and indexes.
 * @evidence contracts/performance.md#bound-retention-and-release-resources This registry instance retains its inherited snapshot, every registered root and ordered view without eviction; metadata/provenance/refusal bytes and index state grow with preparations while the instance remains reachable. It owns no directory handle or artifact deletion policy.
 */
export namespace RuntimeManifestRegistry {
  let environmentManifestCache: RuntimeManifest | null | undefined;

  /**
   * Manifests of the roots this process prepared itself, in preparation order.
   * Only registerManifest appends owned snapshots; nothing removes from it.
   */
  const registeredManifests: RuntimeManifest[] = [];

  let manifestView: readonly RuntimeManifest[] | undefined;

  /**
   * Admit one checked preparation in order, detached from its caller's object.
   * The registry copies and freezes the metadata, output names and source
   * associations without freezing the caller's values. Later caller mutation
   * cannot change the build served by an existing ownership index.
   *
   * Invalid metadata throws before admission; this function neither builds the
   * project nor proves that its producer's source observations are
   * trustworthy.
   *
   * @evidence contracts/common.md#principled-implementation Admission validates the manifest grammar and captures all serving metadata, output names, format options and source arrays as owned frozen values, so a cached index cannot be paired with a later caller replacement.
   * @evidence contracts/common.md#clear-and-simple-design One explicit admission operation owns the transfer from a callback result to stable registry metadata; index construction and actual producer observation remain with their existing owners.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only owned copies are frozen; neither a foreign object mutation nor a filename-based fallback supplies missing build provenance.
   * @evidence contracts/common.md#meaningful-documentation Separate native paragraphs explain copying, order, caller mutation, validation failure and the distinction between representation and trustworthy producer observations.
   * @evidence contracts/portability.md#os-neutral-implementation Admission preserves validated native path strings exactly; absolute filename grammar is delegated to RuntimeEmitProvenance without case folding or separator conversion.
   * @evidence contracts/performance.md#efficient-algorithms Snapshot copying and validation visit output, provenance/source and refusal entries, with path/text processing and temporary entry-pair/array allocations. One snapshot is appended without rescanning older builds; fixed top-level field count does not bound association bytes.
   * @evidence contracts/performance.md#reuse-equivalent-work An admitted snapshot supplies one stable identity to every ownership lookup; admission invalidates only the combined manifest view, and never reuses a previous build's callback result as a new preparation.
   * @evidence contracts/performance.md#bound-retention-and-release-resources This registry instance retains one owned metadata snapshot per preparation without eviction, growing with output/provenance/refusal entries and text while reachable. Supported caller arrays are copied rather than retained, and no native handle is acquired.
   */
  export function registerManifest(manifest: RuntimeManifest): void {
    const captured = snapshotManifest(manifest);
    if (
      !isRuntimeManifestShape(captured) ||
      !RuntimeEmitProvenance.isRecord(captured.emittedSources)
    ) {
      throw new Error(
        "ttsx: checked preparation has invalid runtime manifest metadata",
      );
    }
    registeredManifests.push(captured);
    manifestView = undefined;
  }

  function environmentManifest(): RuntimeManifest | null {
    if (environmentManifestCache !== undefined) {
      return environmentManifestCache;
    }
    const file = process.env.TTSX_RUNTIME_MANIFEST;
    if (file === undefined || file.length === 0) {
      environmentManifestCache = null;
      return environmentManifestCache;
    }
    let value: unknown;
    try {
      value = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      environmentManifestCache = null;
      return environmentManifestCache;
    }
    environmentManifestCache = takeInheritedManifest(value);
    return environmentManifestCache;
  }

  /**
   * Take ownership of the JSON a direct ttsx child just parsed. Unrecognized
   * metadata yields null. A recognized build without compiler provenance throws
   * so the child can retry a corrected manifest.
   *
   * @internal
   * @evidence contracts/common.md#principled-implementation The wire grammar distinguishes malformed metadata from a recognized checked build. Only the latter requires an absolute output-to-source record.
   * @evidence contracts/common.md#clear-and-simple-design This decoder owns the parsed value. The environment reader owns file access and memoization.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The shared provenance validator rejects missing observations without inferring ownership from output names.
   * @evidence contracts/common.md#meaningful-documentation The caller transfers a fresh parse and can distinguish absence from a retryable provenance failure.
   * @evidence contracts/portability.md#os-neutral-implementation Native path checks apply to compiler coordinates and preserve the relative output list's slash separators.
   * @evidence contracts/performance.md#efficient-algorithms Validation visits each output, source and path, with one temporary pair per output in the provenance check. Freezing reuses the parsed collections. Only top-level metadata and filtered diagnostic entries need a new record.
   * @evidence contracts/performance.md#reuse-equivalent-work The environment reader shares a successful decode and ordinary absence. An invalid provenance record leaves no cached result.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The returned snapshot keeps one build's metadata. A rejected value leaves no retained state or open file in this decoder.
   */
  export function takeInheritedManifest(
    value: unknown,
  ): RuntimeManifest | null {
    if (!isRuntimeManifestShape(value)) return null;
    const { emittedSources, emittedSourceProofFailures, ...metadata } = value;
    if (!RuntimeEmitProvenance.isRecord(emittedSources)) {
      throw new Error(
        "ttsx: inherited runtime manifest has no valid compiler emit provenance; prepare the entry again with this ttsc version",
      );
    }
    // JSON.parse gave the child exclusive ownership of every list (#3301).
    // Leave unknown metadata alone and freeze only the supported collections.
    for (const output in emittedSources)
      if (Object.hasOwn(emittedSources, output))
        Object.freeze(emittedSources[output]);
    Object.freeze(metadata.outputs);
    Object.freeze(metadata.systemProjectRoots);
    Object.freeze(metadata.moduleOptions);
    return Object.freeze({
      ...metadata,
      ...diagnostics(emittedSourceProofFailures),
      emittedSources: Object.freeze(emittedSources),
    });
  }

  /**
   * Every checked entry emit available to this runtime, in ownership order. An
   * unreadable or malformed inherited manifest contributes no entry.
   *
   * A recognizable build manifest without valid emit provenance throws an
   * unsupported-manifest error rather than silently changing its serving lane.
   * The returned view and build metadata are owned frozen snapshots, shared
   * until a later registration adds another checked preparation.
   *
   * @evidence contracts/common.md#principled-implementation The inherited checked build precedes roots prepared here; malformed JSON contributes no manifest, while a recognizable build without actual emit provenance fails explicitly because its original preparation inputs are unavailable.
   * @evidence contracts/common.md#clear-and-simple-design The accessor assembles and shares one ordered view of owned manifest snapshots without exposing its mutable registration array or lazy environment decoding.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The accessor supplies only the supported inherited and registered lanes and does not invent an unchecked fallback manifest.
   * @evidence contracts/common.md#meaningful-documentation Native prose defines ordering, unreadable/malformed absence, explicit missing-provenance failure and frozen-view lifetime rather than merely repeating the return type.
   * @evidence contracts/portability.md#os-neutral-implementation The inherited path is read through Node fs; returned manifests retain native build paths and protocol output spelling without separator or case conversion here.
   * @evidence contracts/performance.md#efficient-algorithms View construction copies M manifest references on first access or after registration. Inherited decoding reads uncapped JSON, validates paths and freezes the parsed ownership lists. Only a provenance error permits another read.
   * @evidence contracts/performance.md#reuse-equivalent-work Lazy decoding shares successful or ordinary absent inherited state within this module instance, not a process-wide registry singleton. Registration invalidates the ordered view without changing earlier snapshots; rejected provenance is not memoized.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources First access acquires the instance-owned inherited snapshot/absence and frozen ordered view; registration replaces the view while callers may retain older returned arrays. Current metadata stays registry-owned without eviction, and this accessor opens no retained descriptor or running task.
   */
  export function runtimeManifests(): readonly RuntimeManifest[] {
    const inherited = environmentManifest();
    manifestView ??= Object.freeze(
      inherited === null
        ? [...registeredManifests]
        : [inherited, ...registeredManifests],
    );
    return manifestView;
  }

  /**
   * Find the manifest whose checked build emitted `real`, the physical path the
   * caller resolved for the module it is loading, and that emit.
   *
   * A manifest's prepared root is matched first, by its recorded source, so a
   * root keeps precedence over other preparations. The optional predicate
   * qualifies output from other roots. Every match, including the prepared
   * root, requires the ownership index's actual compiler output-to-source
   * observations and physical source identity. A file no manifest compiled gets
   * `null` and belongs to another lane, however many emitted files share its
   * name. The result can check another source against this same build. Producer
   * observations and immutable emit are trusted preparation premises, not
   * authenticated current contents; unavailable or ambiguous provenance and
   * native identity failures can throw rather than return null.
   *
   * @evidence contracts/common.md#principled-implementation A prepared entry gets first ownership lookup. Other matches also pass the caller's qualification. Every match requires actual emitted-source observations in its build index.
   * @evidence contracts/common.md#clear-and-simple-design Two passes enforce entry precedence. Relative imports can reuse the selected build's index without selecting another manifest for the dependency.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No basename fallback or unchecked-file substitution stands in for proof that a selected manifest compiled the requested source.
   * @evidence contracts/common.md#meaningful-documentation Native prose states prepared-entry precedence, trusted preparation premises, null lane selection and possible provenance/native identity exceptions without certifying current contents.
   * @evidence contracts/portability.md#os-neutral-implementation The caller's one physical resolution is compared with each prepared root's own, resolved once per manifest, and with the compiler's captured source coordinates in EmitOwnershipIndex; filename existence and OS-name case folding cannot certify ownership.
   * @evidence contracts/performance.md#efficient-algorithms Two manifest passes enforce precedence without sorting. The filter runs only for matching build output in the second pass. The selected result alone acquires reader callbacks. Later queries reuse each build's index and reobserve its native aliases.
   * @evidence contracts/performance.md#reuse-equivalent-work Immutable prepared emit permits one preindexed association record per manifest across import specifiers; query aliases remain fresh and a newly prepared build supplies a distinct manifest identity.
   * @evidence contracts/performance.md#bound-retention-and-release-resources WeakMap indexes follow retained manifest objects; this registry instance keeps registered snapshots and their association/refusal text without eviction while reachable. Current alias observations are call-local rather than a queried-spelling history; artifact storage and immutable-retention policy belong to preparation owners.
   */
  export function findEntryEmit(
    real: string,
    accept?: (manifest: RuntimeManifest) => boolean,
  ): {
    /** Proven owning output; a later missing file remains an output read error. */
    emittedFile: string;

    /** Checked build whose recorded associations established this ownership. */
    manifest: RuntimeManifest;
    /** Generation-owned byte reader for emitted JavaScript and source maps. */
    readFile: (file: string) => string | null;

    /** Whether this same build emitted another resolved source. */
    containsSource: (source: string) => boolean;
  } | null {
    const manifests = runtimeManifests();
    for (const candidate of manifests) {
      if (
        candidate.entrySource !== undefined &&
        candidate.entryFile !== undefined &&
        entrySource(candidate) === real
      ) {
        const emit = entryEmitFor(candidate, real);
        if (emit !== null) return emit;
      }
    }
    for (const candidate of manifests) {
      const emit = entryEmitFor(candidate, real, accept);
      if (emit !== null) return emit;
    }
    return null;
  }

  function entryEmitFor(
    manifest: RuntimeManifest,
    physical: string,
    accept?: (manifest: RuntimeManifest) => boolean,
  ) {
    const index = ownershipIndex(manifest);
    const emittedFile = index.findPhysical(physical);
    if (emittedFile === null || (accept !== undefined && !accept(manifest)))
      return null;
    return {
      emittedFile,
      manifest,
      readFile: (file: string) => index.readOutput(file),
      containsSource: (source: string) => index.findPhysical(source) !== null,
    };
  }

  /**
   * The physical path of a manifest's prepared root, resolved once. A checked
   * preparation records the entry it compiled, and every module load asks
   * whether it is that entry, so resolving the recorded path per load cost one
   * native resolution per module per manifest (samchon/ttsc#1852).
   */
  function entrySource(manifest: RuntimeManifest): string {
    let physical = entrySources.get(manifest);
    if (physical === undefined) {
      physical = realPath(manifest.entrySource!);
      entrySources.set(manifest, physical);
    }
    return physical;
  }

  const entrySources = new WeakMap<RuntimeManifest, string>();

  /**
   * The ownership index of one manifest's build, created on first use. The
   * association record and immutable emit are trusted preparation premises, so
   * one index can serve multiple import specifiers; this cache does not
   * authenticate external artifact mutation. Query aliases are still resolved
   * afresh by the index.
   */
  function ownershipIndex(manifest: RuntimeManifest): EmitOwnershipIndex {
    let index = ownershipIndexes.get(manifest);
    if (index === undefined) {
      index = new EmitOwnershipIndex({
        emitDir: manifest.emitDir,
        bundledOutputs: manifest.bundledOutputs,
        outputs: manifest.outputs,
        emittedSources: manifest.emittedSources,
        emittedSourceProofFailures: manifest.emittedSourceProofFailures,
        rootDir: manifest.rootDir,
      });
      ownershipIndexes.set(manifest, index);
    }
    return index;
  }

  const ownershipIndexes = new WeakMap<RuntimeManifest, EmitOwnershipIndex>();

  /** Only string diagnostics survive either admission path. */
  function diagnostics(
    value: unknown,
  ): Pick<RuntimeManifest, "emittedSourceProofFailures"> {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return {};
    return {
      emittedSourceProofFailures: Object.freeze(
        Object.fromEntries(
          Object.entries(value).filter(
            ([, reason]) => typeof reason === "string",
          ),
        ),
      ),
    };
  }

  /** Capture only owned arrays/records; callers retain their mutable originals. */
  function snapshotManifest(manifest: RuntimeManifest): RuntimeManifest {
    const {
      outputs,
      moduleOptions,
      emittedSources,
      emittedSourceProofFailures,
      ...metadata
    } = manifest;
    return Object.freeze({
      ...metadata,
      ...diagnostics(emittedSourceProofFailures),
      ...(manifest.systemProjectRoots === undefined
        ? {}
        : {
            systemProjectRoots: Object.freeze([...manifest.systemProjectRoots]),
          }),
      ...(outputs === undefined
        ? {}
        : {
            outputs: Array.isArray(outputs)
              ? Object.freeze([...outputs])
              : outputs,
          }),
      ...(moduleOptions === undefined
        ? {}
        : {
            moduleOptions:
              moduleOptions !== null &&
              typeof moduleOptions === "object" &&
              !Array.isArray(moduleOptions)
                ? Object.freeze({ ...moduleOptions })
                : moduleOptions,
          }),
      emittedSources:
        emittedSources !== null &&
        typeof emittedSources === "object" &&
        !Array.isArray(emittedSources)
          ? Object.freeze(
              Object.fromEntries(
                Object.entries(emittedSources).map(([output, sources]) => [
                  output,
                  Array.isArray(sources)
                    ? Object.freeze([...sources])
                    : sources,
                ]),
              ),
            )
          : emittedSources,
    });
  }

  function isRuntimeManifestShape(value: unknown): value is Omit<
    RuntimeManifest,
    "emittedSources"
  > & {
    emittedSources?: unknown;
  } {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return false;
    }
    const manifest = value as Record<string, unknown>;
    if (
      manifest.bundledOutputs !== undefined &&
      manifest.bundledOutputs !== true
    )
      return false;
    for (const key of ["projectRoot", "rootDir", "emitDir", "depCacheDir"]) {
      if (typeof manifest[key] !== "string") return false;
    }
    for (const key of ["entrySource", "entryFile", "orphanCacheDir"]) {
      if (manifest[key] !== undefined && typeof manifest[key] !== "string") {
        return false;
      }
    }
    if (
      manifest.runDir !== undefined &&
      (typeof manifest.runDir !== "string" || !path.isAbsolute(manifest.runDir))
    )
      return false;
    if (
      manifest.tsconfig !== undefined &&
      (typeof manifest.tsconfig !== "string" ||
        !path.isAbsolute(manifest.tsconfig))
    )
      return false;
    if (
      manifest.outputs !== undefined &&
      (!Array.isArray(manifest.outputs) ||
        !manifest.outputs.every((output) => typeof output === "string"))
    ) {
      return false;
    }
    if (
      manifest.systemProjectRoots !== undefined &&
      (!Array.isArray(manifest.systemProjectRoots) ||
        !manifest.systemProjectRoots.every(
          (root) => typeof root === "string" && path.isAbsolute(root),
        ))
    )
      return false;
    if (manifest.moduleOptions !== undefined) {
      if (
        manifest.moduleOptions === null ||
        typeof manifest.moduleOptions !== "object" ||
        Array.isArray(manifest.moduleOptions)
      ) {
        return false;
      }
      const { module } = manifest.moduleOptions as Record<string, unknown>;
      if (module !== undefined && typeof module !== "string") return false;
    }
    return manifest.plugins === undefined || manifest.plugins === false;
  }
}
