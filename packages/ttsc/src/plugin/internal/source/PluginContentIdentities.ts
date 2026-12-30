import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { E2ETrace } from "../../../internal/E2ETrace";
import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import { systemTempOutsideProject } from "../../../internal/systemTempOutsideProject";
import { HeldTerminationSignals } from "../../../system/process/HeldTerminationSignals";
import { PluginCacheRecord } from "../PluginCacheRecord";
import type { IPluginSourceListing } from "./IPluginSourceListing";
import { SourceBuildCacheLayout } from "./SourceBuildCacheLayout";
import type { SourceBuildCachePreparation } from "./SourceBuildCachePreparation";
import { collectClockProbes } from "./collectClockProbes";
import { collectPluginSourceFiles } from "./collectPluginSourceFiles";
import { pluginSourceCacheConflict } from "./pluginSourceCacheConflict";
import { pluginSourceCovers } from "./pluginSourceCovers";
import { pluginSourceDirectoryEvidence } from "./pluginSourceDirectoryEvidence";
import { pluginSourceFilesSignature } from "./pluginSourceFilesSignature";
import { readPluginSourceDigest } from "./readPluginSourceDigest";
import { recordCacheFileUse } from "./recordCacheFileUse";
import { resolveSourceBuildCachePaths } from "./resolveSourceBuildCachePaths";
import { ttscBuildLabel } from "./ttscBuildLabel";

/**
 * Content identities a plugin load proves from metadata instead of bytes, kept
 * in the plugin cache root so they outlive the process that read them.
 *
 * WARNING (#1721, #1722, #1723): a warm plugin load must not pay for its
 * inputs' bytes. Before this owner existed, every launch, every `ttsx` process,
 * every `@ttsc/unplugin` worker and the build-environment worker re-read the
 * plugin module, the ttsc overlays, the whole GOROOT and the Go and JavaScript
 * runtimes, because each earlier fix (#1186, #1712) kept its reuse inside one
 * process. A process is not the unit of reuse: a CLI launch is one process. Any
 * new content identity on the load path belongs here, and a memo that only
 * lives in module state is not a fix for this class.
 *
 * A record pairs the digest of a selected population with the metadata
 * signature of that population, and is trusted only under the separable-stamp
 * rule settled by #1227 and #1344: every stamp must be strictly older than a
 * reference minted on the same device by this store's own write, so no later
 * write can share a recorded tick. References are minted on the cache root's
 * volume and on the volumes of the temporary directories the environment names,
 * which usually hold the project, its plugins and toolchain, and a
 * system-installed runtime together. A record is written only when the
 * signature observed before the content read equals the one observed after it
 * and both are separable. Reuse still assumes the filesystem reports writes in
 * its metadata (identity, size, modification and change times); change time
 * moves on every write and cannot be restored by an ordinary process.
 *
 * Content is read when a device has no reference, a stamp is not separable, or
 * an observation or record cannot qualify. Only the files of an SDK get a
 * reference without a probe there (`observedClockReferences`). A package store
 * path and a read-only directory mode establish no authority over descendant
 * contents.
 *
 * Records live in single-file cache parts (`SourceBuildCacheLayout`), so the
 * opportunistic collector ages them out and `ttsc clean` removes them. Their
 * identity includes the record format and the ttsc version, so a release that
 * changes a digest rule never reads another release's records.
 *
 * @evidence contracts/common.md#principled-implementation Metadata stands for recorded content only under the established separable-stamp rule, with before/after agreement around the content read; every unproved premise falls back to the content reader.
 * @evidence contracts/common.md#clear-and-simple-design One store owns opening, record identity, reuse and publication; callers supply only the population observation and the content reader they already own.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No path-only or process-permanent memo stands for content; unseparable or failed observations take the actual content read.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state the regression this owner prevents, the separable-stamp premise, the fallback and the storage lifetime.
 * @evidence contracts/portability.md#os-neutral-implementation References are keyed by the native device that minted them and stamps are compared per device.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups operations; each member states its own work.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Members define the reuse identity and its validity.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Members define what they retain and when it is released.
 */
export namespace PluginContentIdentities {
  /**
   * One opened record store: the physical cache root, the clock references
   * available during its lifetime.
   *
   * @evidence contracts/common.md#principled-implementation The reference is minted by this store's own write before any observation it judges, so stamps strictly older than it cannot share a later write's tick.
   * @evidence contracts/common.md#clear-and-simple-design Root, references, listings and version travel together so every record of one load is judged against the state observed when the store opened and one product version.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The record stores observed state, not an expected digest.
   * @evidence contracts/common.md#meaningful-documentation Members document their provenance and lifetime.
   * @evidence contracts/portability.md#os-neutral-implementation The reference map is keyed by native device identifiers.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record type runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type grants no reuse by itself; digest owns it.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The opener owns the store for one load or one build; it retains one reference for each device of the cache root, the temporary directories and the project.
   */
  export interface Store {
    /** Physical cache root that holds the identity and answer parts. */
    readonly root: string;

    /**
     * Modification stamp of a probe written by this store, by device. A stamp
     * on a device absent here is never separable.
     */
    readonly references: ReadonlyMap<bigint, bigint>;

    /**
     * Devices on which this store's probe moved its directory's stamps, so a
     * directory's stamps there witness its entries (`IPluginSourceListing`).
     */
    readonly listings: ReadonlySet<bigint>;

    /** Ttsc package version entering every record identity. */
    readonly version: string;
  }

  /**
   * One population's metadata signature and whether every stamp in it is
   * separable from the store's reference.
   *
   * @evidence contracts/common.md#principled-implementation Signature and separability are observed together from the same metadata reading.
   * @evidence contracts/common.md#clear-and-simple-design Two fields carry exactly what digest compares and admits.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The signature is never treated as content; only the paired record digest is.
   * @evidence contracts/common.md#meaningful-documentation Members state their meaning.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The observer that builds it owns native metadata semantics.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record type runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type grants no reuse by itself.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns its short lifetime.
   */
  export interface Observation {
    /** Whether every stamp precedes the reference of its own device. */
    readonly separable: boolean;

    /** Metadata signature of the whole selected population. */
    readonly signature: string;
  }

  /**
   * Open the store under a plugin cache root and mint its cache-volume clock
   * reference, or return `undefined` when the root cannot hold records, so
   * callers read content as they did without one.
   *
   * The root follows the plugin cache policy (`resolveSourceBuildCachePaths`):
   * an explicit `cacheDir`, `TTSC_CACHE_DIR`, or the workspace-local default. A
   * default root is marked as selected before its first write, as every other
   * default writer does, so a later root search never mistakes the new payload
   * for an older orphan. One reference is minted in the root's identity
   * directory, and the store exists only when that write succeeds. The volumes
   * the cache root does not cover get theirs from {@link temporaryReference}.
   * The store asks it once, when a proof needs another device or a caller
   * requests the references before compilation via
   * {@link ensureTemporaryReference}.
   *
   * A root inside any of `sources` is refused before anything is written: the
   * build rejects such a cache (`SourcePluginAdmission`), and a record written
   * there would change the very source it describes.
   *
   * The first store of a root creates its folders, up to `node_modules` of the
   * project. Only a recorded `ttsx` build asks whether the project's own folder
   * is older than the reference (samchon/ttsc#2897). An ordered store waits up
   * to 50 ms for the tick to end when it creates the folders or finds a recent
   * creation hint. Plain stores never wait. Evicting a hint can cost reuse on a
   * coarse clock. Every store still checks the stamps against a fresh reference
   * on their device.
   *
   * @param props.projectRoot Project whose cache root is selected.
   * @param props.cache The load's shared selection for the same project,
   *   `cacheDir` and environment; without it the root is selected here.
   * @param props.cacheDir Explicit caller cache root, when one was given.
   * @param props.env Effective environment selecting `TTSC_CACHE_DIR`.
   * @param props.sources Plugin source directories the root must lie outside.
   * @param props.ordered Whether to wait for recently created folders before
   *   minting the reference.
   * @param temporary Mints the other references, given the devices the cache
   *   root's own probe covers.
   * @param settled Waits until folders created here are older than a reference.
   * @evidence contracts/common.md#principled-implementation The root is marked before its first default write and an owned probe provides its reference. Cross-device proofs lazily mint the other references with owned precedence and union listing semantics.
   * @evidence contracts/common.md#clear-and-simple-design Root selection and probe creation delegate to their existing owners.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No wall clock or historical stamp substitutes for the minted reference.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs describe root selection, marker ordering, the lazy probe and the undefined fallback.
   * @evidence contracts/portability.md#os-neutral-implementation Native paths and device identities carry filesystem semantics. Environment names use the shared reader.
   * @evidence contracts/performance.md#efficient-algorithms Opening mints one owned probe and reads no plugin source. A creation or a lookup of pending hints resolves the physical root once. Only the first ordered open with a creation or hint calls settle. The optional second step validates each temporary root, its device and directory owner before it writes.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each load needs a freshly minted reference; reusing an older one would defeat the separation premise.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each probe is removed in its owner's finally and the empty per-user temporary directories remain stable across loads. The store retains one reference per device. The private WeakMap entry drops with the store. At most 64 physical paths await an ordered open. Their lengths depend on the selected roots.
   */
  export function open(
    props: {
      projectRoot: string;
      cache?: Pick<SourceBuildCachePreparation, "select">;
      cacheDir?: string;
      env: NodeJS.ProcessEnv;
      sources?: readonly string[];
      ordered?: boolean;
    },
    temporary: typeof temporaryReference = temporaryReference,
    settled: typeof settle = settle,
  ): Store | undefined {
    try {
      const { root: selected } =
        props.cache?.select() ??
        resolveSourceBuildCachePaths(
          props.projectRoot,
          props.cacheDir,
          props.env,
        );
      if (coversRoot(selected, props.sources ?? [])) return undefined;
      const root =
        props.cacheDir || SidecarEnvironment.read(props.env, "TTSC_CACHE_DIR")
          ? selected
          : SourceBuildCacheLayout.markDefaultWorkspaceCacheRoot(selected);
      const identities = path.join(
        root,
        SourceBuildCacheLayout.IDENTITY_CACHE_DIRNAME,
      );
      const created = !fs.existsSync(identities);
      if (created) fs.mkdirSync(identities, { recursive: true });
      if (created || (props.ordered && createdRoots.size !== 0)) {
        const physical = nativeRealpath(root);
        // A recreated folder starts a new tick even at the same path.
        const pending = createdRoots.delete(physical);
        if (props.ordered) {
          if (created || pending) settled(root, identities, 50);
        } else {
          createdRoots.add(physical);
          if (createdRoots.size > 64)
            createdRoots.delete(createdRoots.values().next().value!);
        }
      }
      const owned = mint(identities);
      if (owned.references.size === 0) return undefined;
      // The cache root's device covers the project, its installed plugins and
      // the toolchain bundled with them. A runtime or SDK installed elsewhere,
      // typically on the system drive, is judged against a reference minted
      // lazily in a per-user directory below a system temporary directory, only
      // when a proof meets a device absent from owned.references.
      let temporaryMinted = false;
      const references = new (class extends Map<bigint, bigint> {
        public override get(device: bigint): bigint | undefined {
          if (!owned.references.has(device)) ensureTemporary();
          return super.get(device);
        }

        public override has(device: bigint): boolean {
          if (!owned.references.has(device)) ensureTemporary();
          return super.has(device);
        }
      })(owned.references);
      const listings = new (class extends Set<bigint> {
        public override has(device: bigint): boolean {
          if (!owned.references.has(device)) ensureTemporary();
          return super.has(device);
        }
      })(owned.listings);
      const ensureTemporary = (): void => {
        if (temporaryMinted) return;
        temporaryMinted = true;
        const second = temporary(props.projectRoot, owned.references);
        for (const [device, stamp] of second.references) {
          // Keep owned precedence over temporary on the same device.
          if (!Map.prototype.has.call(references, device)) {
            Map.prototype.set.call(references, device, stamp);
          }
        }
        for (const device of second.listings) {
          Set.prototype.add.call(listings, device);
        }
      };
      // WARNING (#1726): resolve no module here. A descriptor evaluator opens a
      // store under its resolution recorder, and any lookup becomes an input of
      // the descriptor it did not read (`ttscBuildLabel`).
      const store: Store = {
        root,
        references,
        listings,
        version: ttscBuildLabel(),
      };
      temporaryMinters.set(store, ensureTemporary);
      return store;
    } catch {
      return undefined;
    }
  }

  /**
   * Explicitly mint the store's clock references of the other volumes now, at
   * most once per store.
   *
   * Callers that snapshot `store.references` before a compile to prove later
   * post-compile or parked traces (`RuntimeBuildInputs`) call this before the
   * compile starts so any cross-volume reference predates the compile.
   *
   * @param store The opened store, if any.
   * @evidence contracts/common.md#principled-implementation Forces the store's own probes of the other volumes ahead of a bracketed compile without minting them again when already minted.
   * @evidence contracts/common.md#clear-and-simple-design One explicit entry point triggers the store's lazy temporaryReference closure without exposing internal mutable maps.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Mints a real probe through temporaryReference rather than synthesizing a timestamp or reusing a past store's probe.
   * @evidence contracts/common.md#meaningful-documentation States why pre-compile callers invoke this explicitly and its at-most-once semantics.
   * @evidence contracts/portability.md#os-neutral-implementation Delegates directly to the store's native temporaryReference probe.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time WeakMap lookup plus at most one probe for each other volume per store; no-op on subsequent calls.
   * @evidence contracts/performance.md#reuse-equivalent-work Idempotent per store; once minted, subsequent calls and cross-device lookups reuse that store's reference.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Retains no additional state beyond the store's WeakMap entry, which releases when the store is dropped.
   */
  export function ensureTemporaryReference(store: Store | undefined): void {
    if (store !== undefined) temporaryMinters.get(store)?.();
  }

  /**
   * The store when its root and record folders lie outside `sources`, otherwise
   * `undefined`. A loader opens its store before descriptor evaluation names
   * the plugin sources, then narrows it here before any source is proven, so a
   * misplaced cache, which the build rejects, never receives records inside a
   * user's source tree.
   *
   * @param store The opened store, if any.
   * @param sources Plugin source directories the root must lie outside.
   * @evidence contracts/common.md#principled-implementation The build and store check both spellings and current targets with the same source directory exclusions.
   * @evidence contracts/common.md#clear-and-simple-design One predicate shared by open and late narrowing.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A covered root withdraws persistence rather than writing into a source.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains the two-phase opening.
   * @evidence contracts/portability.md#os-neutral-implementation Containment uses native path grammar.
   * @evidence contracts/performance.md#efficient-algorithms Up to two containment checks per source and destination plus native resolution of each distinct root or its existing prefix.
   * @evidence contracts/performance.md#reuse-equivalent-work The cache target is shared across source checks in this call only.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function outside(
    store: Store | undefined,
    sources: readonly string[],
  ): Store | undefined {
    return store === undefined || coversRoot(store.root, sources)
      ? undefined
      : store;
  }

  /**
   * The digest of one population: the recorded one while its metadata still
   * holds and is separable, otherwise a fresh content reading, recorded when
   * its metadata held still and separable around the read.
   *
   * A population whose selection would include the store's own root is never
   * recorded, since writing a record would change what it describes; a root
   * below a pruned directory such as `node_modules` is outside every
   * selection.
   *
   * @param store The opened store, or `undefined` to read content only.
   * @param kind Population family; records of different families never mix.
   * @param subject Absolute population path identifying the record.
   * @param observe Current signature of the population against references,
   *   given the listing the record holds, if any; an observer that lists its
   *   population returns the listing for the record.
   * @param read The owning content reader; its result is the digest.
   * @evidence contracts/common.md#principled-implementation A record is used only when the current separable signature equals the recorded one; publication requires equal separable signatures before and after the actual content read. A recorded listing only shortens how the observer reaches the current signature.
   * @evidence contracts/common.md#clear-and-simple-design The caller keeps population selection and content hashing; this function owns lookup, reuse and publication in one place.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Corrupt or foreign records and unseparable observations cause the real read.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs state the reuse condition, and the self-containment exclusion; parameters describe their roles.
   * @evidence contracts/portability.md#os-neutral-implementation Separability is the observer's per-device judgement; record files use native path joins and atomic same-directory replacement.
   * @evidence contracts/performance.md#efficient-algorithms A hit uses one population observation. A qualified listing lets the observer check its recorded members without enumerating their directories. A miss adds the content read and checks again only when the initial observation was separable. Record identity hashes fixed framing text.
   * @evidence contracts/performance.md#reuse-equivalent-work Processes share a digest only for the same family, subject, version and current separable signature that the producing read was bracketed by, and an observer's listing with it.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One small file per subject is published atomically and aged out by the single-file collector; the first hit of a store refreshes its use time, or rewrites it once with the listing its walk read. The store keeps each record it used, without a listing, until it is dropped.
   */
  export function digest(
    store: Store | undefined,
    kind: string,
    subject: string,
    observe: (
      references: ReadonlyMap<bigint, bigint>,
      listing?: IPluginSourceListing,
    ) =>
      | (Observation & { readonly listing?: IPluginSourceListing })
      | undefined,
    read: () => string,
  ): string {
    if (
      store === undefined ||
      (kind === "plugin-source"
        ? coversRoot(store.root, [subject])
        : pluginSourceCovers(subject, store.root, "directory"))
    )
      return read();
    const file = recordFile(store, kind, subject);
    const held = heldRecords.get(store);
    const recent = held?.get(file);
    let known = recent ?? readRecord(file, store.version, kind, subject);
    const before = observe(store.references, known?.listing);
    // Another process may have recorded the population this one now sees.
    if (recent !== undefined && recent.signature !== before?.signature)
      known = readRecord(file, store.version, kind, subject);
    if (before?.separable === true) {
      if (known !== undefined && known.signature === before.signature) {
        // A walk that could state every directory leaves the listing it read,
        // so a record written where the premise was not yet shown, or whose
        // listing moved without changing the population, is replayed next time.
        if (before.listing !== undefined && before.listing !== known.listing)
          try {
            SourceBuildCacheLayout.prepareRecordDirectory(file);
            SourceBuildCacheLayout.replaceCacheMetadataFile(
              file,
              PluginCacheRecord.encode(file, {
                ...known,
                listing: before.listing,
              } satisfies IRecord),
            );
          } catch {
            // The record still stands; only the next proof walks again.
          }
        else if (known !== recent) {
          recordCacheFileUse(file);
          // A listing can name thousands of files, so it stays on disk.
          if (known.listing === undefined) {
            if (held === undefined)
              heldRecords.set(store, new Map([[file, known]]));
            else held.set(file, known);
          }
        }
        E2ETrace.capabilityResolution("plugin-content-identity", {
          kind,
          subject,
          outcome: "reused",
        });
        return known.digest;
      }
    }
    const value = read();
    // Only a separable pre-read observation can authorize publication; skip the
    // post-read observation when the record cannot be written anyway.
    // On a miss, a listing borrowed from disk cannot supply both sides of
    // publication. Confirm its population with a fresh walk.
    const after =
      before?.separable === true
        ? observe(
            store.references,
            before.listing === known?.listing ? undefined : before.listing,
          )
        : undefined;
    const recorded =
      before?.separable === true &&
      after?.separable === true &&
      before.signature === after.signature;
    if (recorded) {
      try {
        SourceBuildCacheLayout.prepareRecordDirectory(file);
        SourceBuildCacheLayout.replaceCacheMetadataFile(
          file,
          PluginCacheRecord.encode(file, {
            format: FORMAT,
            version: store.version,
            kind,
            subject,
            signature: after.signature,
            digest: value,
            ...(after.listing === undefined ? {} : { listing: after.listing }),
          } satisfies IRecord),
        );
      } catch {
        // A record is an optimization; the digest just read stands.
      }
    }
    E2ETrace.capabilityResolution("plugin-content-identity", {
      kind,
      subject,
      outcome: recorded ? "recorded" : "read",
    });
    return value;
  }

  /**
   * The `pluginSourceDigest` of a plugin source directory, proven from the
   * metadata of exactly the files that digest reads.
   *
   * The record keeps the population's listing (`IPluginSourceListing`), so a
   * later proof states its directories' stamps instead of enumerating them: a
   * source tree of thousands of files took seconds to enumerate on every plugin
   * load and a single metadata pass to replay (samchon/ttsc#1852).
   *
   * @param store The opened store, or `undefined` to read content only.
   * @param directory The source directory.
   * @param enumerate The walk a proof falls back to when it cannot replay the
   *   recorded listing.
   * @param observe Receive selected paths from proofs and reads. A miss can
   *   report a path more than once.
   * @evidence contracts/common.md#principled-implementation The signature walks, or replays a recorded listing of, the same `collectPluginSourceFiles` population the digest reads, with the capability cache's separable-stamp evidence; additions, removals and renames change that population and the stamps of the directory they happen in.
   * @evidence contracts/common.md#clear-and-simple-design Selection and hashing remain with their owners; this adapter only names the family and subject and supplies the store's evidence.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Links and unreadable files fail as the content reader would; no metadata stands for a file the digest does not read, and a directory whose stamps moved is listed again.
   * @evidence contracts/common.md#meaningful-documentation Native prose names the shared population and the listing kept with it.
   * @evidence contracts/portability.md#os-neutral-implementation Native lstat device/inode/link/mode/size/stamps form each file's and directory's signature; directory stamps witness entries only on a device the store saw move them.
   * @evidence contracts/performance.md#efficient-algorithms A hit with a held listing stats D directories and F files without listing or reading. A miss reads B bytes from a fresh walk. On a separable miss the final metadata pass replays a listing gathered in this call while its stamps hold. A listing borrowed from disk requires a fresh walk for publication.
   * @evidence contracts/performance.md#reuse-equivalent-work Loads in any process share a directory digest while its separable signature holds, and its listing while its directories' stamps do.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Storage belongs to digest.
   */
  export function sourceDirectory(
    store: Store | undefined,
    directory: string,
    enumerate: typeof collectPluginSourceFiles = collectPluginSourceFiles,
    observe?: (file: string) => void,
  ): string {
    const resolved = path.resolve(directory);
    return digest(
      store,
      "plugin-source",
      resolved,
      (references, known) => {
        const evidence = sourceEvidence(references);
        return pluginSourceFilesSignature(
          resolved,
          observe === undefined
            ? evidence
            : (file) => {
                observe(file);
                return evidence(file);
              },
          {
            directory: (entry) =>
              pluginSourceDirectoryEvidence(entry, references, store!.listings),
            known,
          },
          enumerate,
        );
      },
      () => readPluginSourceDigest(resolved, observe),
    );
  }

  /**
   * One regular file's metadata signature, following links, and whether its
   * stamp is separable; `undefined` when it cannot be stated.
   *
   * @param references The store's device references.
   * @param file Physical or followed path, including raw POSIX filename bytes.
   * @evidence contracts/common.md#principled-implementation Device, inode, mode, size and both stamps move on replacement or write; separability requires a same-device reference strictly newer than both the modification and change stamps (#2197).
   * @evidence contracts/common.md#clear-and-simple-design One stat produces both fields used by digest.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A non-regular or unreadable file yields no observation, so the content reader decides.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the following-link semantics and undefined meaning.
   * @evidence contracts/portability.md#os-neutral-implementation Node bigint stat supplies native identity and nanosecond stamps.
   * @evidence contracts/performance.md#efficient-algorithms One native stat and fixed numeric formatting.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work This is a fresh observation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function fileObservation(
    references: ReadonlyMap<bigint, bigint>,
    file: string | Buffer,
  ): Observation | undefined {
    try {
      return statObservation(references, fs.statSync(file, { bigint: true }));
    } catch {
      return undefined;
    }
  }

  /**
   * The observation {@link fileObservation} makes, from metadata the caller
   * already read; `undefined` when it does not describe a regular file.
   *
   * A caller that needs a file's metadata for another decision, such as whether
   * the entry is a link, states the observation from that same reading instead
   * of asking the filesystem twice.
   *
   * @param references The store's device references.
   * @param stats Metadata of the file, following links.
   * @evidence contracts/common.md#principled-implementation The signature and separability are functions of one metadata reading, so a caller's reading and this observation cannot describe different states of the file.
   * @evidence contracts/common.md#clear-and-simple-design fileObservation delegates here; the signature has one definition.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A non-regular entry yields no observation, so the content reader decides.
   * @evidence contracts/common.md#meaningful-documentation Native prose states why a caller supplies its own reading and the undefined meaning.
   * @evidence contracts/portability.md#os-neutral-implementation Node bigint metadata supplies native identity and nanosecond stamps.
   * @evidence contracts/performance.md#efficient-algorithms Fixed numeric formatting of one reading; no filesystem request.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A projection of supplied metadata.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function statObservation(
    references: ReadonlyMap<bigint, bigint>,
    stats: fs.BigIntStats,
  ): Observation | undefined {
    if (!stats.isFile()) return undefined;
    return {
      separable: separable(references, stats),
      signature: [
        stats.dev,
        stats.ino,
        stats.mode,
        stats.size,
        stats.mtimeNs,
        stats.ctimeNs,
      ].join(":"),
    };
  }

  /**
   * Where a record of `kind` about `subject` lives in the store, for an owner
   * that keeps its own record shape beside the digest records.
   *
   * The location carries the record format, the ttsc version, the family and
   * the subject, so families and releases never read each other's files, and it
   * lies in the collected identity directory with every other record.
   *
   * @param store The opened store.
   * @param kind Record family; it must differ from every digest family.
   * @param subject Absolute path the record describes.
   * @evidence contracts/common.md#principled-implementation One keyed location per family and subject, shared with digest records, keeps every identity record under the same collection and cleaning policy.
   * @evidence contracts/common.md#clear-and-simple-design The private locator is exposed unchanged rather than duplicated by a second owner.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The family name separates record shapes; no shape is guessed from a file's content.
   * @evidence contracts/common.md#meaningful-documentation Native prose states what the location encodes and who collects it.
   * @evidence contracts/portability.md#os-neutral-implementation Native path joins under the store's physical root.
   * @evidence contracts/performance.md#efficient-algorithms One hash of fixed framing text.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure function of its arguments.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function recordLocation(
    store: Store,
    kind: string,
    subject: string,
  ): string {
    return recordFile(store, kind, subject);
  }

  /**
   * Whether both stamps of an entry are strictly older than the reference its
   * device minted.
   *
   * An archive or a copy keeps the modification stamp of its source, so only
   * the change stamp tells that such a file was written just now.
   *
   * @param references The store's device references.
   * @param stats Observed metadata.
   * @evidence contracts/common.md#principled-implementation A strictly newer same-device reference separates the modification tick and the change tick; restoring an old mtime cannot separate a fresh ctime.
   * @evidence contracts/common.md#clear-and-simple-design One lookup supplies the reference for both stamp comparisons, and no caller can ask for less.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing reference is never replaced by wall time.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the strict ordering and why one stamp is not enough.
   * @evidence contracts/portability.md#os-neutral-implementation References are matched by native device identifier.
   * @evidence contracts/performance.md#efficient-algorithms One map lookup and at most two bigint comparisons.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A scalar predicate.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function separable(
    references: ReadonlyMap<bigint, bigint>,
    stats: fs.BigIntStats,
  ): boolean {
    const minted = references.get(stats.dev);
    return (
      minted !== undefined && stats.mtimeNs < minted && stats.ctimeNs < minted
    );
  }

  /**
   * A clock reference minted by a write of the cache's own: the modification
   * stamp a fresh probe file got in `directory`, by the device that reported
   * it.
   *
   * A stamp strictly older than the same device's fresh reference satisfies the
   * separation policy. Reuse still assumes the filesystem's reported metadata
   * reflects writes; the comparison cannot certify arbitrary timestamp
   * restoration or future clock behavior. The probe is the cache's own file,
   * named for this call, and removal is attempted at once, so concurrent
   * readers never lend each other a reference. A failed write, or a population
   * on another device, leaves nothing separable, and the proof reads the
   * files.
   *
   * @param directory Cache-owned directory.
   * @evidence contracts/common.md#principled-implementation A unique freshly-written file supplies its native device/mtime reference; acquisition failure clears the witness, and observers require a matching device and strictly older reported stamp under the metadata policy.
   * @evidence contracts/common.md#clear-and-simple-design The function returns only device-to-stamp evidence and owns its transient probe from creation through cleanup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Random probe identity avoids borrowing a concurrent call's witness; failed acquisition does not substitute wall-clock guesses for device evidence.
   * @evidence contracts/common.md#meaningful-documentation Native JSDoc explains ended ticks, cross-device refusal and probe lifetime in separate paragraphs; tag separation follows the documentation skill.
   * @evidence contracts/portability.md#os-neutral-implementation Native joins and bigint lstat use the actual filesystem's device/stamp values; no fixed timestamp precision or OS-specific temp path is assumed.
   * @evidence contracts/performance.md#efficient-algorithms Probe path/UUID/hrtime text construction and mkdir/write/lstat/removal queries produce a witness without reading any population bytes.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each proof needs a fresh clock reference; sharing an earlier probe would defeat the rollback/separation premise.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The unique call-owned probe is removed in finally even after acquisition failure; removal is best effort and the returned map contains at most its single observed device.
   */
  export function mintReference(
    directory: string,
  ): ReadonlyMap<bigint, bigint> {
    return mint(directory).references;
  }

  /**
   * Wait until a file the caller just wrote is separable from a clock reference
   * minted after it: until a fresh probe in `directory` reports a modification
   * stamp strictly newer than both of the file's stamps.
   *
   * A proof refuses an input whose stamps share the tick of the reference it is
   * judged by, since a write in that tick could follow the reference. A writer
   * whose own input is proven right after the write, such as the kept config a
   * `ttsx` build reads, would refuse it on every filesystem whose metadata
   * clock is coarser than the time between the write and the build's reference:
   * about fifteen milliseconds on Windows. Waiting for the tick to end lets the
   * build that reads the file be stored or adopted. The wait gives up after
   * `limit` milliseconds, leaving the file unseparated: a clock coarser than
   * that, such as FAT's two seconds, costs the wait as well as the store it
   * cost before. It gives up at once when no probe can be minted on the file's
   * device.
   *
   * @param file The file the caller wrote.
   * @param directory A cache-owned directory on the file's device for the
   *   probe.
   * @param limit The most milliseconds to wait.
   * @returns Whether the file is separable from the last probe.
   * @evidence contracts/common.md#principled-implementation The predicate is the same strict separation (`separable`) every bracketed proof applies, against a real probe minted after the write; the loop ends when that holds or the bound passes.
   * @evidence contracts/common.md#clear-and-simple-design One loop composes the existing probe and predicate with the shared blocking wait; callers name only the file, the probe directory and an optional bound.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No stamp is rewritten and no wall time stands in for a reference: only a probe the device stamped decides.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs state the refused tick, the writer that meets it and the bound.
   * @evidence contracts/portability.md#os-neutral-implementation The condition reads the device's own stamps, so a fine-grained clock settles at once and a coarse one after its tick, with no platform branch.
   * @evidence contracts/performance.md#efficient-algorithms One lstat and one probe per attempt, with a one-millisecond sleep between attempts, so the wait is about one metadata tick.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each attempt needs a probe newer than the last; an earlier one cannot separate the write.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each probe is removed at once by `mint`; the wait is bounded by `limit` and sets held termination listeners aside while it sleeps.
   */
  export function settle(
    file: string,
    directory: string,
    limit: number = 1_000,
  ): boolean {
    const deadline = performance.now() + limit;
    for (;;) {
      let stats: fs.BigIntStats;
      try {
        stats = fs.lstatSync(file, { bigint: true });
      } catch {
        return false;
      }
      const references = mint(directory).references;
      // A refused probe, or one on another device, can never separate it.
      if (!references.has(stats.dev)) return false;
      if (separable(references, stats)) return true;
      const remaining = deadline - performance.now();
      if (remaining <= 0) return false;
      HeldTerminationSignals.sleep(Math.min(1, remaining));
    }
  }

  /**
   * {@link mintReference}, and whether the probe's directory moved both of its
   * stamps when the probe was created in it: the premise under which a
   * directory's stamps witness its entries (`IPluginSourceListing`). The
   * directory's stamps are taken only when it existed before this call, so a
   * directory created now, whose stamps are new anyway, proves nothing; a
   * creation within the tick of the directory's last change leaves the device
   * unproven for this store, which only costs enumeration.
   */
  function mint(directory: string): {
    references: Map<bigint, bigint>;
    listings: Set<bigint>;
  } {
    const references = new Map<bigint, bigint>();
    const listings = new Set<bigint>();
    const probe = path.join(
      directory,
      `clock-${process.pid}-${crypto.randomUUID()}.probe`,
    );
    let ownsProbe = false;
    try {
      const parent = fs.lstatSync(directory, {
        bigint: true,
        throwIfNoEntry: false,
      });
      if (parent !== undefined && !parent.isDirectory())
        return { references, listings };
      if (parent === undefined) fs.mkdirSync(directory, { recursive: true });
      const fd = fs.openSync(probe, "wx");
      ownsProbe = true;
      try {
        fs.writeFileSync(fd, `${process.hrtime.bigint()}\n`);
      } finally {
        fs.closeSync(fd);
      }
      const stats = fs.lstatSync(probe, { bigint: true });
      references.set(stats.dev, stats.mtimeNs);
      if (parent !== undefined) {
        const moved = fs.lstatSync(directory, { bigint: true });
        if (
          moved.dev === stats.dev &&
          moved.mtimeNs > parent.mtimeNs &&
          moved.ctimeNs > parent.ctimeNs
        )
          listings.add(stats.dev);
      }
    } catch {
      references.clear();
      listings.clear();
    } finally {
      try {
        if (ownsProbe) fs.rmSync(probe, { force: true });
      } catch {
        // A leftover probe contains this call's hrtime text, not source data.
      }
    }
    return { references, listings };
  }

  /**
   * One plugin source file's metadata signature, and whether its stamps are
   * separable from `references`, for `pluginSourceFilesSignature`.
   *
   * The files the digest reads are regular files (`collectPluginSourceFiles`),
   * so these fields are the observer's metadata signature. Native metadata
   * reflecting a write/replacement is a reuse premise; the signature is not
   * itself a content hash or proof against arbitrary timestamp restoration.
   *
   * @param references The clock references minted for this proof.
   * @evidence contracts/common.md#principled-implementation lstat device/inode/link/mode/size/timestamps form the regular-file metadata signature; both stamps strictly before the reference mark separation for a matching device under the native metadata policy, without observing content.
   * @evidence contracts/common.md#clear-and-simple-design A closure carries one proof's device references and maps each requested file to signature/separation together.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unreadable files return no witness, and unmatched device or same/newer stamps cannot authorize digest reuse.
   * @evidence contracts/common.md#meaningful-documentation Native JSDoc states the regular-file premise and reference origin, with separate acknowledgment prose following the documentation skill.
   * @evidence contracts/portability.md#os-neutral-implementation Metadata comes from native bigint lstat and actual device IDs; separators join numeric fields only and no host path is manually parsed.
   * @evidence contracts/performance.md#efficient-algorithms Each invocation performs native path/lstat work and formats seven bigint fields without reading content.
   * @evidence contracts/performance.md#reuse-equivalent-work The closure reuses one reference map across files in the same proof, while each file's current metadata is read anew.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The closure retains the supplied reference map until its consumer releases it; no file handle or global population is retained.
   */
  export function sourceEvidence(
    references: ReadonlyMap<bigint, bigint>,
  ): (file: string) => { separable: boolean; signature: string } | undefined {
    return (file) => {
      try {
        const stats = fs.lstatSync(file, { bigint: true });
        return {
          separable: separable(references, stats),
          signature: [
            stats.dev,
            stats.ino,
            stats.nlink,
            stats.mode,
            stats.size,
            stats.mtimeNs,
            stats.ctimeNs,
          ].join(":"),
        };
      } catch {
        return undefined;
      }
    };
  }

  /**
   * Record format tag. Move it whenever the record shape or the meaning of a
   * family's digest changes; the ttsc version already separates releases.
   */
  const FORMAT = "ttsc-content-identity-v3";

  /** Directory below the system temporary directory that holds its probes. */
  const TEMPORARY_REFERENCE_DIRNAME = "ttsc-clock-references";

  /** Per-store lazy temporary-volume minters, released when the store drops. */
  const temporaryMinters = new WeakMap<Store, () => void>();

  /**
   * Records each store already read and touched, by their files. A program asks
   * for its compiler once per module it compiles alone (samchon/ttsc#2525). The
   * subject's metadata is still observed on every request.
   */
  const heldRecords = new WeakMap<Store, Map<string, IRecord>>();

  /**
   * A `ttsx` launch can open plain stores before its ordered store names the
   * same root through a link. Keep the 64 most recent pending physical roots
   * (#3311), matching the working set of createGoToolMemo. An ordered open
   * consumes its hint even if the clock has already advanced.
   */
  const createdRoots = new Set<string>();

  interface IRecord {
    format: string;
    version: string;
    kind: string;
    subject: string;
    signature: string;
    digest: string;

    /** The population's listing, when its observer kept one. */
    listing?: IPluginSourceListing;
  }

  /**
   * Mint one reference on each device that holds a temporary directory the
   * environment names, and on the project's own, except for the devices in
   * `owned`.
   *
   * One temporary directory is not enough. On Windows a project and `TEMP` can
   * lie on one drive while Node and Go are installed on the drive of the
   * profile's own temporary directory (samchon/ttsc#2802). A directory the
   * environment does not name is left alone: a process that redirected its
   * temporary directory and its profile expects no write outside them, and a
   * missing reference costs only a content read. The installation's private
   * directory is used only when nothing else covers the project's device,
   * because asking for it creates it (samchon/ttsc#1972).
   *
   * A probe lives in one directory reused by every load
   * ({@link privateReferenceDirectory}): creating and removing an entry of the
   * temporary directory itself on each load would move that directory's
   * metadata, which is the signature of every missing path below it a
   * descriptor proof observed (#1721).
   *
   * @param projectRoot Project the temporary directories must lie outside.
   * @param owned Devices that already have a reference.
   * @param temporaries The temporary directories to consider, by default those
   *   the environment names.
   * @param deviceOf The device of a directory.
   * @evidence contracts/common.md#principled-implementation The device of each directory decides whether a probe adds anything, and only a private real directory of this user receives one.
   * @evidence contracts/common.md#clear-and-simple-design Directory selection and the probe stay with their owners. This function joins them, once for each uncovered device.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused directory yields no reference rather than a process timestamp.
   * @evidence contracts/common.md#meaningful-documentation Native prose states which devices are covered, why the installation comes last and why the directory persists.
   * @evidence contracts/portability.md#os-neutral-implementation Native device numbers select the directories, without a drive letter or an OS branch.
   * @evidence contracts/performance.md#efficient-algorithms A constant number of metadata requests for each of the few temporary directories, and one probe only for a device not covered yet.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each store needs its own fresh probes; the store asks once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each probe is removed at once and one empty directory per user remains on each device.
   */
  export function temporaryReference(
    projectRoot: string,
    owned: ReadonlyMap<bigint, bigint>,
    temporaries: Iterable<{
      directory: string;
    }> = systemTempOutsideProject.systemCandidates(
      projectRoot,
      systemTempOutsideProject.invocationRoot(process.cwd()),
      systemTempOutsideProject.environmentTemporaries(),
    ),
    deviceOf: (directory: string) => bigint = (directory) =>
      fs.statSync(directory, { bigint: true }).dev,
  ): {
    references: ReadonlyMap<bigint, bigint>;
    listings: ReadonlySet<bigint>;
  } {
    const references = new Map<bigint, bigint>();
    const listings = new Set<bigint>();
    const covered = (directory: string): boolean => {
      const device = deviceOf(directory);
      return owned.has(device) || references.has(device);
    };
    const cover = (parent: string): void => {
      const directory = privateReferenceDirectory(parent);
      if (directory === undefined) return;
      collectClockProbes(directory);
      const minted = mint(directory);
      for (const [device, stamp] of minted.references)
        references.set(device, stamp);
      for (const device of minted.listings) listings.add(device);
    };
    try {
      for (const { directory } of temporaries)
        if (!covered(directory)) cover(directory);
      if (!covered(projectRoot)) {
        const installation =
          systemTempOutsideProject.installationTemp(projectRoot);
        if (installation !== undefined) cover(installation);
      }
    } catch {
      // A device that cannot be read keeps content comparison.
    }
    return { references, listings };
  }

  /**
   * This user's own directory for probes below `parent`, created when absent,
   * or `undefined` when it cannot be used.
   *
   * A shared parent such as POSIX `/tmp` is writable by every user, and a fixed
   * name there could be another user's. The directory is therefore named for
   * this user, created private, and used only while it is a real directory this
   * user owns that nobody else can write to.
   */
  function privateReferenceDirectory(parent: string): string | undefined {
    const uid =
      typeof process.getuid === "function" ? process.getuid() : undefined;
    const directory = path.join(
      parent,
      uid === undefined
        ? TEMPORARY_REFERENCE_DIRNAME
        : `${TEMPORARY_REFERENCE_DIRNAME}-${uid}`,
    );
    try {
      fs.mkdirSync(directory, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return undefined;
    }
    const stats = fs.lstatSync(directory);
    return stats.isDirectory() &&
      (uid === undefined || (stats.uid === uid && (stats.mode & 0o022) === 0))
      ? directory
      : undefined;
  }

  function coversRoot(root: string, sources: readonly string[]): boolean {
    if (sources.length === 0) return false;
    try {
      // A source can itself be named "answers" or "identities" under an
      // otherwise safe parent. Check both before minting the first probe.
      return (
        pluginSourceCacheConflict(
          [
            root,
            path.join(root, SourceBuildCacheLayout.IDENTITY_CACHE_DIRNAME),
            path.join(root, SourceBuildCacheLayout.ANSWER_CACHE_DIRNAME),
          ],
          sources,
        ) !== undefined
      );
    } catch {
      // The optional store needs positive evidence that writes are safe.
      return true;
    }
  }

  function recordFile(store: Store, kind: string, subject: string): string {
    const key = crypto
      .createHash("sha256")
      .update(JSON.stringify([FORMAT, store.version, kind, subject]))
      .digest("hex");
    return path.join(
      store.root,
      SourceBuildCacheLayout.IDENTITY_CACHE_DIRNAME,
      `${key}.json`,
    );
  }

  /** Only this population's listing may reach the observer. */
  function readRecord(
    file: string,
    version: string,
    kind: string,
    subject: string,
  ): IRecord | undefined {
    const value = PluginCacheRecord.read(file) as Partial<IRecord> | undefined;
    return value?.format === FORMAT &&
      value.version === version &&
      value.kind === kind &&
      value.subject === subject &&
      typeof value.signature === "string" &&
      typeof value.digest === "string" &&
      (value.listing === undefined || isListing(value.listing))
      ? (value as IRecord)
      : undefined;
  }

  function isListing(value: unknown): value is IPluginSourceListing {
    const listing = value as Partial<IPluginSourceListing> | null;
    return (
      typeof listing === "object" &&
      listing !== null &&
      Array.isArray(listing.directories) &&
      listing.directories.every(
        (row) =>
          Array.isArray(row) &&
          row.length === 2 &&
          typeof row[0] === "string" &&
          typeof row[1] === "string",
      ) &&
      Array.isArray(listing.files) &&
      listing.files.every((file) => typeof file === "string")
    );
  }
}
