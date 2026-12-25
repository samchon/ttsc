import fs from "node:fs";
import path from "node:path";

/**
 * Observe host-input metadata signatures that survive content-preserving reads
 * while exposing A-B-A replacement.
 *
 * Missing paths are tied to the nearest existing ancestor whose directory
 * metadata changes when the missing branch appears or disappears. That suits a
 * bracket of milliseconds that is taken again when it moved. An evaluation runs
 * for seconds beside programs that write to the same directories, so its proof
 * uses `witness`, in which a directory is told by its identity alone. Within
 * one synchronous observation batch (`createBatch` / `observeAll`), per-path
 * `lstatSync` and symlink-target `statSync` inspections are shared so sibling
 * missing candidates do not repeatedly stat every shared ancestor. Nothing is
 * retained across batches: bracketing callers create separate batches before
 * and after the observed read.
 *
 * @evidence contracts/common.md#principled-implementation Bigint lstatSync and symlink-target statSync capture link and target identity, size and both timestamps; broken links and non-missing filesystem errors return undefined so cache proofs fail closed rather than fabricating stability.
 * @evidence contracts/common.md#clear-and-simple-design One shared helper owns metadata-signature formatting and batch-local ancestor deduplication for both project-host snapshotting and runtime descriptor-config bracketing.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Ancestor sharing lives only inside a single synchronous batch and never crosses before/after observation brackets; production defaults directly to node:fs without monkey-patching globals.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs describe nearest-ancestor binding, broken-link refusal and single-batch scope; members document their individual contracts.
 * @evidence contracts/portability.md#os-neutral-implementation Native path resolution, relative path calculation, dirname root termination and bigint lstat/stat preserve platform link and case behavior without POSIX-only assumptions.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms Individual members state their traversal and syscall costs.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Individual members state batch-local sharing and non-persistence across brackets.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Individual members state batch-local retention and immediate release.
 */
export namespace HostInputMetadataSignatures {
  /**
   * Synchronous metadata primitives used to observe host-input signatures.
   * Production defaults directly to `node:fs`.
   *
   * @evidence contracts/common.md#principled-implementation Explicit lstatSync and statSync callbacks preserve native bigint metadata semantics while allowing unit tests to observe syscall counts without replacing fs globals.
   * @evidence contracts/common.md#clear-and-simple-design Two minimal methods cover link inspection and symlink-target resolution.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Production omits overrides and calls node:fs directly.
   * @evidence contracts/common.md#meaningful-documentation Member comments name the exact node:fs operations.
   * @evidence contracts/portability.md#os-neutral-implementation Native paths pass unchanged to the underlying platform stat calls.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms An interface executes no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work An interface coordinates no caching.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources An interface retains no state or handles.
   */
  export interface FilesystemOperations {
    /** Native lstatSync supporting `{ bigint: true }`. */
    lstatSync: typeof fs.lstatSync;
    /** Native statSync supporting `{ bigint: true }`. */
    statSync: typeof fs.statSync;
  }

  /**
   * What tells one filesystem entry from another. A file or a link is told by
   * its identity, size and both times. A directory is told by its identity
   * alone: a host input records that a directory is there and never what it
   * holds, so an entry another program adds or removes changes nothing that was
   * observed.
   *
   * `driver/resolutioninputs/recorder.cjs` writes the same text, since a Go
   * plugin embeds that file without this one.
   *
   * @evidence contracts/common.md#principled-implementation The compared members are those of the recorded fact: a directory input records presence, whose witness is device, inode and mode, while content needs size and times as well.
   * @evidence contracts/common.md#clear-and-simple-design One rule serves the descriptor observer, the closing comparison of the loader and the runtime input proof.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A directory's times are left out for every directory, not for a recognized path.
   * @evidence contracts/common.md#meaningful-documentation The prose gives the reason for the difference and names the embedded copy.
   * @evidence contracts/portability.md#os-neutral-implementation Bigint device, inode and nanosecond times come unchanged from the platform's stat.
   * @evidence contracts/performance.md#efficient-algorithms At most six numbers are joined, without a system call.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The function formats a reading its caller already took.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the returned text remains.
   */
  export function identity(stats: fs.BigIntStats): string {
    const members = [stats.dev, stats.ino, stats.mode];
    if (!stats.isDirectory())
      members.push(stats.size, stats.mtimeNs, stats.ctimeNs);
    return members.join(":");
  }

  /**
   * One synchronous metadata-signature observation batch.
   *
   * @evidence contracts/common.md#principled-implementation Batch-local inspections serve one synchronous observation point and are discarded when the batch is dropped.
   * @evidence contracts/common.md#clear-and-simple-design Exposes the strict signature and the presence witness over one batch-local path inspection.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Batch state never crosses separate before/after observation points.
   * @evidence contracts/common.md#meaningful-documentation States single-batch scope.
   * @evidence contracts/portability.md#os-neutral-implementation Uses native resolved paths and platform ancestor traversal.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms Delegated to createBatch.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Delegated to createBatch.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Caller drops the batch once the observation point finishes.
   */
  export interface Batch {
    /**
     * Compute the metadata signature of `file` within this observation batch,
     * or `undefined` when a broken link or non-missing filesystem error blocks
     * cache proof.
     *
     * @evidence contracts/common.md#principled-implementation Resolves the path and walks up only on ENOENT/ENOTDIR until an existing non-broken ancestor supplies link and target bigint metadata; any other error returns undefined.
     * @evidence contracts/common.md#clear-and-simple-design Delegates path inspection to the batch map so callers do not manage memo lifetimes manually.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Broken symlinks and permission errors fail closed as undefined instead of synthesizing partial metadata.
     * @evidence contracts/common.md#meaningful-documentation States return value and failure semantics.
     * @evidence contracts/portability.md#os-neutral-implementation Native resolve, relative and dirname handle Windows and POSIX roots uniformly.
     * @evidence contracts/performance.md#efficient-algorithms Each distinct path or ancestor in the batch incurs at most one lstatSync (plus one statSync for a symlink) regardless of how many sibling missing candidates traverse that ancestor.
     * @evidence contracts/performance.md#reuse-equivalent-work Shares path inspections only across sibling queries in this Batch and drops them when the caller releases the batch.
     * @evidence contracts/performance.md#bound-retention-and-release-resources The batch map retains only inspected paths and their stat records for the duration of this synchronous observation point.
     */
    signature(file: string): string | undefined;

    /**
     * The witness a descriptor evaluation records for `file`
     * (`PluginDescriptorInputObserver` and the resolution recorder), or
     * `undefined` under the conditions of {@link signature}. It differs from the
     * signature only in directories, which are told by {@link identity}.
     *
     * @evidence contracts/common.md#principled-implementation The loader compares an evaluation's records with the same facts they were recorded from, so an unrelated entry in a searched directory is not a moved input.
     * @evidence contracts/common.md#clear-and-simple-design The ancestor walk and the inspections are those of the signature; only the formatting differs.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Broken links and unreadable ancestors still have no witness.
     * @evidence contracts/common.md#meaningful-documentation The prose names the producers of the compared text and the one difference.
     * @evidence contracts/portability.md#os-neutral-implementation Native resolution and stat values are used as in the signature.
     * @evidence contracts/performance.md#efficient-algorithms Each distinct path of the batch is inspected at most once.
     * @evidence contracts/performance.md#reuse-equivalent-work Shares the batch's inspections with every other query.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The batch owns the inspections; this query retains nothing more.
     */
    witness(file: string): string | undefined;
  }

  const DEFAULT_FS: FilesystemOperations = {
    lstatSync: fs.lstatSync,
    statSync: fs.statSync,
  };

  type Directory = {
    readonly kind: "directory";
    readonly link: string | undefined;
    readonly target: fs.BigIntStats;
    signature?: string;
    witness?: string;
  };

  type PathInspection =
    | Directory
    | { readonly kind: "file"; readonly suffix: string }
    | { readonly kind: "missing" }
    | { readonly kind: "invalid" };

  /**
   * Create a single-observation-point signature batch backed by `operations`.
   *
   * @evidence contracts/common.md#principled-implementation Inspects each distinct path at most once with bigint lstatSync and symlink-target statSync, failing closed on broken links or unreadable ancestors.
   * @evidence contracts/common.md#clear-and-simple-design Isolates batch-local inspection storage in one factory with no module-level cache.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing persists past the returned batch, and production calls node:fs directly.
   * @evidence contracts/common.md#meaningful-documentation States factory scope and default node:fs operations.
   * @evidence contracts/portability.md#os-neutral-implementation Uses native path operations and bigint lstat/stat across platforms.
   * @evidence contracts/performance.md#efficient-algorithms Deduplicates repeated ancestor lstatSync calls across missing candidates and duplicate inputs within one batch in linear time over distinct visited paths.
   * @evidence contracts/performance.md#reuse-equivalent-work Siblings reuse the same formatted ancestor within one observation. Directory witnesses stay distinct from strict signatures.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The inspection map belongs exclusively to the returned Batch and holds no file descriptors or cross-call state.
   */
  export function createBatch(
    operations: Partial<FilesystemOperations> = {},
  ): Batch {
    const ops = filesystem(operations);
    const cache = new Map<string, PathInspection>();
    return {
      signature: (file) =>
        observeSignature(ops, cache, path.resolve(file), "signature"),
      witness: (file) =>
        observeSignature(ops, cache, path.resolve(file), "witness"),
    };
  }

  /**
   * Observe metadata signatures for every path in `files` within one shared
   * synchronous batch, returning `undefined` if any entry cannot be proved.
   *
   * @evidence contracts/common.md#principled-implementation Maps every resolved path to its bigint metadata signature and returns undefined immediately if any path hits a broken link or unreadable filesystem error.
   * @evidence contracts/common.md#clear-and-simple-design Wraps one call-local batch over the input list so bracketing callers never share state across before/after reads.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Fails closed on any unprovable entry instead of omitting it from the returned map.
   * @evidence contracts/common.md#meaningful-documentation States batch observation and fail-closed undefined return.
   * @evidence contracts/portability.md#os-neutral-implementation Uses native path resolution and platform bigint stat semantics.
   * @evidence contracts/performance.md#efficient-algorithms Visits each input once and stats each distinct path or missing-candidate ancestor at most once per call, avoiding O(N * depth) repeated ancestor lstatSync storms.
   * @evidence contracts/performance.md#reuse-equivalent-work Reuses ancestor inspections strictly within this single call; subsequent calls observe the filesystem afresh.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The batch map is discarded on return; only the caller-owned signature record escapes.
   */
  export function observeAll(
    files: readonly string[],
    operations: Partial<FilesystemOperations> = {},
  ): Record<string, string> | undefined {
    const ops = filesystem(operations);
    const cache = new Map<string, PathInspection>();
    const output: Record<string, string> = {};
    for (const file of files) {
      const requested = path.resolve(file);
      const signature = observeSignature(ops, cache, requested, "signature");
      if (signature === undefined) return undefined;
      output[requested] = signature;
    }
    return output;
  }

  function filesystem(
    operations: Partial<FilesystemOperations>,
  ): FilesystemOperations {
    const { lstatSync, statSync } = operations;
    if (lstatSync === undefined && statSync === undefined) return DEFAULT_FS;
    return {
      lstatSync: lstatSync ?? DEFAULT_FS.lstatSync,
      statSync: statSync ?? DEFAULT_FS.statSync,
    };
  }

  function inspectPath(
    ops: FilesystemOperations,
    cache: Map<string, PathInspection>,
    target: string,
  ): PathInspection {
    const cached = cache.get(target);
    if (cached !== undefined) return cached;
    let inspection: PathInspection;
    try {
      const link = ops.lstatSync(target, { bigint: true });
      let reached = link;
      if (link.isSymbolicLink()) {
        try {
          reached = ops.statSync(target, { bigint: true });
        } catch {
          // A broken link's own metadata cannot expose its target appearing
          // and disappearing during evaluation. Decline cache proof instead.
          inspection = { kind: "invalid" };
          cache.set(target, inspection);
          return inspection;
        }
      }
      const source = link === reached ? undefined : everyMember(link);
      if (reached.isDirectory())
        inspection = { kind: "directory", link: source, target: reached };
      else {
        // Files have the same representation in both modes. Drop the stat
        // records as soon as the string is available.
        const value = everyMember(reached);
        inspection = { kind: "file", suffix: `${source ?? value}:${value}` };
      }
    } catch (error) {
      inspection = isMissingPathError(error)
        ? { kind: "missing" }
        : { kind: "invalid" };
    }
    cache.set(target, inspection);
    return inspection;
  }

  /** Every member that moves with an entry or, in a directory, with its own. */
  function everyMember(stats: fs.BigIntStats): string {
    return [
      stats.dev,
      stats.ino,
      stats.mode,
      stats.size,
      stats.mtimeNs,
      stats.ctimeNs,
    ].join(":");
  }

  /** The link and target suffix is shared by every missing sibling (#3185). */
  function directorySuffix(
    entry: Directory,
    mode: "signature" | "witness",
  ): string {
    const known = entry[mode];
    if (known !== undefined) return known;
    const target =
      mode === "witness" ? identity(entry.target) : everyMember(entry.target);
    const value = `${entry.link ?? target}:${target}`;
    entry[mode] = value;
    return value;
  }

  function observeSignature(
    ops: FilesystemOperations,
    cache: Map<string, PathInspection>,
    requested: string,
    mode: "signature" | "witness",
  ): string | undefined {
    let current = requested;
    for (;;) {
      const inspection = inspectPath(ops, cache, current);
      if (inspection.kind === "file" || inspection.kind === "directory") {
        const tail =
          current === requested ? "" : path.relative(current, requested);
        const suffix =
          inspection.kind === "file"
            ? inspection.suffix
            : directorySuffix(inspection, mode);
        return `${tail}:${suffix}`;
      }
      if (inspection.kind === "invalid") return undefined;
      const parent = path.dirname(current);
      if (parent === current) return undefined;
      current = parent;
    }
  }

  function isMissingPathError(error: unknown): boolean {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}
