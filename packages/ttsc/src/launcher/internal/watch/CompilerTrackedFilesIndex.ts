import path from "node:path";

import type { ProjectInputPathIdentityContext } from "../../../internal/pathIdentity/ProjectInputPathIdentityContext";
import { resolveFilesystemPath } from "../../../internal/pathIdentity/resolveFilesystemPath";
import { WatchPaths } from "./WatchPaths";

/**
 * Caller-owned lexical pre-filter index over an immutable tracked-file map.
 *
 * `planCompilerDirectoryWatchEvent` and `WatchTopology` frequently check
 * whether an untracked path matches any tracked file, contains a tracked file,
 * or carries a tracked member's extension. On large Programs (18,000+ files),
 * linearly scanning `trackedFiles.values()` per event burns hundreds of
 * milliseconds of CPU per untracked file event (#2113).
 *
 * Every entry in `trackedFiles` is indexed once by its ASCII-folded resolved
 * path, its ASCII-folded ancestor directories, and its lower-case extension.
 * Paths containing any non-ASCII character keep their exact spelling in a set.
 * A single parent can put the whole program there. Exact lookups and removals
 * need no scan, while alias checks still visit each candidate (#3111).
 *
 * @evidence contracts/common.md#principled-implementation ASCII-folded exact paths and ancestors are necessary conditions for ASCII lexical matching and containment; non-ASCII entries remain explicitly enumerated for full native verification.
 * @evidence contracts/common.md#clear-and-simple-design One namespace builds a single immutable index shared by event planning, own-write filtering and directory-extension checks.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Non-ASCII spellings are never folded or dropped; every ASCII hit is still verified by the caller's native lexical identity relation.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state the problem on large Programs, the ASCII necessary condition and non-ASCII preservation.
 * @evidence contracts/portability.md#os-neutral-implementation `resolveFilesystemPath` and `node:path` apply host path normalization and ancestor traversal without assuming filesystem case sensitivity.
 * @evidence contracts/performance.md#efficient-algorithms Construction runs one linear pass over tracked files and distinct directories, enabling O(1) extension lookups and O(1) rejection of unrelated ASCII paths.
 * @evidence contracts/performance.md#reuse-equivalent-work Callers key one index to an immutable tracked-file map reference and reuse it across every watch event until membership changes.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The namespace retains no cache; returned index structures transfer to the caller and expire when replaced.
 */
export namespace CompilerTrackedFilesIndex {
  /**
   * Indexed view of one immutable `trackedFiles` population.
   *
   * @evidence contracts/common.md#principled-implementation Stores exact ASCII-folded paths, ASCII-folded ancestors, lower-case extensions and all non-ASCII paths separately so callers never miss a lexical alias.
   * @evidence contracts/common.md#clear-and-simple-design Four readonly collections expose the exact lookups needed by event planning and own-write checks.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The separate set preserves each original non-ASCII spelling for native alias checks.
   * @evidence contracts/common.md#meaningful-documentation Each field states its normalized key and membership meaning.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The interface defines data fields without executing native operations.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The interface executes no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The interface coordinates no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The interface acquires no resource; lifetime belongs to its caller.
   */
  export interface Index {
    /**
     * Lower-cased `resolveFilesystemPath` of every ASCII tracked file and every
     * ancestor directory above it.
     */
    readonly ancestorLowers: ReadonlySet<string>;
    /**
     * ASCII tracked files grouped by
     * `resolveFilesystemPath(file).toLowerCase()`.
     */
    readonly byLower: ReadonlyMap<string, readonly string[]>;
    /** Lower-case `path.extname` of every tracked file. */
    readonly extensions: ReadonlySet<string>;
    /** Tracked files whose resolved spelling contains a non-ASCII character. */
    readonly nonAscii: ReadonlySet<string>;
    /** Platform path grammar used to normalize and split keys in this index. */
    readonly platform: NodeJS.Platform;
  }

  /**
   * Whether `value` consists solely of ASCII code points (`0x00..0x7F`).
   *
   * @evidence contracts/common.md#principled-implementation Matches the exact ASCII range folded by `createFilesystemPathIdentityContext` so non-ASCII strings take the unnarrowed native path.
   * @evidence contracts/common.md#clear-and-simple-design One shared predicate prevents callers from drifting on the ASCII boundary.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No Unicode case folding is assumed outside ASCII.
   * @evidence contracts/common.md#meaningful-documentation States the exact code-point range.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure code-point test with no native boundary.
   * @evidence contracts/performance.md#efficient-algorithms Single linear scan over string characters.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure predicate on one string.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isAscii(value: string): boolean {
    for (let index = 0; index < value.length; index++) {
      if (value.charCodeAt(index) > 0x7f) return false;
    }
    return true;
  }

  /**
   * Build an immutable lexical pre-filter index for `trackedFiles`.
   *
   * @evidence contracts/common.md#principled-implementation Indexes every value in `trackedFiles`, separating ASCII paths from non-ASCII paths and recording every ancestor directory of ASCII members.
   * @evidence contracts/common.md#clear-and-simple-design One pass populates exact-path, ancestor, non-ASCII and extension indexes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No tracked file is omitted; non-ASCII spellings are preserved verbatim in `nonAscii`.
   * @evidence contracts/common.md#meaningful-documentation States the indexed population.
   * @evidence contracts/portability.md#os-neutral-implementation Uses `resolveFilesystemPath` and the supplied platform's `node:path` grammar (`path.win32` or `path.posix`) for path normalization, extension extraction and parent traversal.
   * @evidence contracts/performance.md#efficient-algorithms Visits each file once and stops each ancestor walk at the first already-indexed directory, costing O(F + D) rather than O(F * depth).
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers reuse the returned index across events while their tracked-file map stays unchanged.
   * @evidence contracts/performance.md#bound-retention-and-release-resources All structures transfer to the caller; nothing is retained in module state.
   */
  export function create(
    trackedFiles: ReadonlyMap<string, string>,
    platform: NodeJS.Platform = process.platform,
  ): Index {
    const index: Owned = {
      ancestorLowers: new Set(),
      byLower: new Map(),
      children: new Map(),
      extensionCounts: new Map(),
      extensions: new Set(),
      nonAscii: new Set(),
      nonAsciiParents: new Map(),
      platform,
    };
    for (const file of trackedFiles.values()) admit(index, file);
    return index;
  }

  /**
   * Move `index`, whose owner no longer uses it for the earlier population, to
   * the current one by the files that came and left (#2149).
   *
   * The result is the index {@link create} builds over the same population; an
   * index another call site assembled itself is built anew.
   *
   * @evidence contracts/common.md#principled-implementation Counts per extension and per directory tell when the last file that needed an entry left, so the result equals a new index.
   * @evidence contracts/common.md#clear-and-simple-design Creation and revision share one admission rule, with one retirement beside it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An index without the counts is rebuilt instead of being edited on a guess.
   * @evidence contracts/common.md#meaningful-documentation The comment states the ownership premise and the equality with a new index.
   * @evidence contracts/portability.md#os-neutral-implementation Paths resolve and fold through the same platform rule creation uses.
   * @evidence contracts/performance.md#efficient-algorithms Revision visits changed paths and their ancestors. Non-ASCII removals use keyed deletion. ASCII removals search only the bucket of equal folded names.
   * @evidence contracts/performance.md#reuse-equivalent-work Entries of unchanged files stand.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Entries leave with their last file, and the earlier index shares its storage with the result.
   */
  export function revise(
    index: Index,
    trackedFiles: ReadonlyMap<string, string>,
    added: readonly string[],
    removed: readonly string[],
  ): Index {
    if (!("children" in index)) return create(trackedFiles, index.platform);
    const owned = index as Owned;
    for (const file of removed) retire(owned, file);
    for (const file of added) admit(owned, file);
    return { ...owned };
  }

  /**
   * Whether a cache write names a compiler member or one of its directories.
   * Unlike event routing, this requires containment by lexical key (#3131).
   *
   * @evidence contracts/common.md#principled-implementation The transaction checks lexical containment at component boundaries.
   * @evidence contracts/common.md#clear-and-simple-design One query owns the candidate selection and exact check.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A folded prefix alone never establishes membership.
   * @evidence contracts/common.md#meaningful-documentation The summary distinguishes containment from alias routing.
   * @evidence contracts/portability.md#os-neutral-implementation The identity context supplies the path grammar and case observations.
   * @evidence contracts/performance.md#efficient-algorithms A miss outside the tracked directories needs at most three indexed lookups. A possible hit can visit every member.
   * @evidence contracts/performance.md#reuse-equivalent-work The query borrows the current tracked index.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The query keeps no result.
   */
  export function holdsCompilerInput(
    index: Index,
    files: ReadonlyMap<string, string>,
    changed: string,
    identities: ProjectInputPathIdentityContext,
  ): boolean {
    const resolved = resolveFilesystemPath(changed, identities.platform);
    const folded = resolved.toLowerCase();
    let candidates: Iterable<string> | undefined;
    if (
      identities.platform === index.platform &&
      !index.ancestorLowers.has(folded)
    ) {
      if (index.nonAscii.size === 0) return false;
      // A directory must be an ancestor. A file must have a tracked parent.
      // Keep the complete fallback for an externally supplied index.
      if ("nonAsciiParents" in index) {
        const parents = (index as Owned).nonAsciiParents;
        const api = index.platform === "win32" ? path.win32 : path.posix;
        if (!parents.has(folded) && !parents.has(api.dirname(folded)))
          return false;
      }
      candidates = index.nonAscii;
    }
    for (const file of candidates ?? files.values())
      if (
        resolveFilesystemPath(file, identities.platform)
          .toLowerCase()
          .startsWith(folded) &&
        WatchPaths.isPathWithin(changed, file, identities)
      )
        return true;
    return false;
  }

  /**
   * Return members at or below the name delivered by a directory watcher.
   *
   * @evidence contracts/common.md#principled-implementation The watch transaction confirms lexical containment for every candidate.
   * @evidence contracts/common.md#clear-and-simple-design The index selects candidates and the caller owns subsequent file observations.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unicode and ambiguous spellings remain eligible for native case checks.
   * @evidence contracts/common.md#meaningful-documentation The query includes the entry itself as well as descendants.
   * @evidence contracts/portability.md#os-neutral-implementation The transaction supplies both path grammar and case authority. An incompatible index cannot narrow the population.
   * @evidence contracts/performance.md#efficient-algorithms An absent ASCII key visits only non-ASCII members. An unambiguous ASCII leaf in an ASCII program costs one comparison. Directories and ambiguous names can require a full pass.
   * @evidence contracts/performance.md#reuse-equivalent-work Each query borrows the current index and the caller's identity observations.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Only the resulting members escape the call.
   */
  export function membersWithin(
    index: Index,
    files: ReadonlyMap<string, string>,
    directory: string,
    identities: ProjectInputPathIdentityContext,
  ): string[] {
    const resolved = resolveFilesystemPath(directory, identities.platform);
    let candidates: Iterable<string> | undefined;
    if (index.platform === identities.platform && isAscii(resolved)) {
      const lower = resolved.toLowerCase();
      if (!index.ancestorLowers.has(lower)) candidates = index.nonAscii;
      else candidates = singleLeaf(index, lower);
    }
    const members: string[] = [];
    for (const file of candidates ?? files.values())
      if (identities.lexicalIsWithin(directory, file)) members.push(file);
    return members;
  }

  /**
   * The sole spelling at a folded ASCII key if no member lies below it.
   * A file and a directory can share that key (#3116, #3217).
   *
   * @evidence contracts/common.md#principled-implementation A single ASCII spelling suffices only when the index rules out both children and non-ASCII aliases.
   * @evidence contracts/common.md#clear-and-simple-design Containment and case invalidation share the same proof that a key names only a file.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An index without child counts supplies no proof.
   * @evidence contracts/common.md#meaningful-documentation The input is the resolved ASCII path folded by the caller.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The index and caller already resolved the key.
   * @evidence contracts/performance.md#efficient-algorithms Two indexed lookups and two size checks suffice.
   * @evidence contracts/performance.md#reuse-equivalent-work The original bucket and the counts maintained by revision serve each query.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller borrows a bucket from the index.
   */
  export function singleLeaf(
    index: Index,
    lower: string,
  ): readonly string[] | undefined {
    if (
      index.nonAscii.size !== 0 ||
      !("children" in index) ||
      (index as Owned).children.has(lower)
    )
      return undefined;
    const bucket = index.byLower.get(lower);
    return bucket?.length === 1 ? bucket : undefined;
  }

  /** An index with the counts that let one file leave it. */
  type Owned = {
    ancestorLowers: Set<string>;
    byLower: Map<string, string[]>;
    /** How many indexed entries lie directly in each indexed directory. */
    children: Map<string, number>;
    extensionCounts: Map<string, number>;
    extensions: Set<string>;
    nonAscii: Set<string>;
    /** Non-ASCII members and occupied subdirectories directly below each key. */
    nonAsciiParents: Map<string, number>;
    platform: NodeJS.Platform;
  };

  /** Only the first arrival or last departure changes the next parent. */
  function countParents(index: Owned, resolved: string, delta: 1 | -1): void {
    const { dirname } = index.platform === "win32" ? path.win32 : path.posix;
    const parents = index.nonAsciiParents;
    let current = dirname(resolved.toLowerCase());
    for (;;) {
      const count = (parents.get(current) ?? 0) + delta;
      if (count === 0) parents.delete(current);
      else {
        parents.set(current, count);
        if (delta < 0 || count > 1) return;
      }
      const parent = dirname(current);
      if (parent === current) return;
      current = parent;
    }
  }

  function admit(index: Owned, file: string): void {
    const pathApi = index.platform === "win32" ? path.win32 : path.posix;
    const extension = pathApi.extname(file).toLowerCase();
    if (extension !== "") {
      index.extensions.add(extension);
      index.extensionCounts.set(
        extension,
        (index.extensionCounts.get(extension) ?? 0) + 1,
      );
    }
    const resolved = resolveFilesystemPath(file, index.platform);
    if (!isAscii(resolved)) {
      index.nonAscii.add(file);
      countParents(index, resolved, 1);
      return;
    }
    const lower = resolved.toLowerCase();
    const bucket = index.byLower.get(lower);
    if (bucket === undefined) index.byLower.set(lower, [file]);
    else bucket.push(file);
    for (let current = lower; !index.ancestorLowers.has(current); ) {
      index.ancestorLowers.add(current);
      const parent = pathApi.dirname(current);
      if (parent === current) break;
      index.children.set(parent, (index.children.get(parent) ?? 0) + 1);
      current = parent;
    }
  }

  function retire(index: Owned, file: string): void {
    const pathApi = index.platform === "win32" ? path.win32 : path.posix;
    const extension = pathApi.extname(file).toLowerCase();
    if (extension !== "") {
      const count = index.extensionCounts.get(extension)! - 1;
      if (count === 0) {
        index.extensionCounts.delete(extension);
        index.extensions.delete(extension);
      } else index.extensionCounts.set(extension, count);
    }
    const resolved = resolveFilesystemPath(file, index.platform);
    if (!isAscii(resolved)) {
      index.nonAscii.delete(file);
      countParents(index, resolved, -1);
      return;
    }
    const lower = resolved.toLowerCase();
    const bucket = index.byLower.get(lower)!;
    bucket.splice(bucket.indexOf(file), 1);
    if (bucket.length !== 0) return;
    index.byLower.delete(lower);
    // Leave every directory this file alone kept indexed. A file that is also
    // an ancestor of another entry still has children and stays.
    for (let current = lower; !index.children.has(current); ) {
      if (index.byLower.has(current)) break;
      index.ancestorLowers.delete(current);
      const parent = pathApi.dirname(current);
      if (parent === current) break;
      const count = index.children.get(parent)! - 1;
      if (count !== 0) {
        index.children.set(parent, count);
        break;
      }
      index.children.delete(parent);
      current = parent;
    }
  }
}
