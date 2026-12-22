import path from "node:path";

import type { ProjectInputPathIdentityContext } from "../../../internal/pathIdentity/ProjectInputPathIdentityContext";
import { createProjectInputPathIdentityContext } from "../../../internal/pathIdentity/createProjectInputPathIdentityContext";
import { resolveFilesystemPath } from "../../../internal/pathIdentity/resolveFilesystemPath";
import type { CompilerDirectoryWatchEventPlan } from "./CompilerDirectoryWatchEventPlan";
import { CompilerTrackedFilesIndex } from "./CompilerTrackedFilesIndex";
import { WatchPaths } from "./WatchPaths";
import { compilerMayReadName } from "./compilerMayReadName";

/**
 * Plan one compiler-directory event without relying on backend timing.
 *
 * A named content change of a tracked file is a candidate on every platform. On
 * POSIX the file has a watcher of its own too, and either can miss what the
 * other hears: on macOS a directory watch has heard a config edit its file
 * watch never delivered. Both are decided from the bytes
 * (`WatchTopology.compilerChangesToReport`), so the first to see the edit
 * reports it once. A named rename selects the surviving file for rearming; an
 * unnamed event conservatively selects every surviving tracked input below the
 * watch root as a change candidate and for non-Windows rearming. The caller
 * verifies actual content/owner movement before reporting; an event alone does
 * not prove inode replacement. The plan rearms no file on Windows, where only a
 * link has a watcher of its own and the topology rearms it itself. A named
 * event for an untracked path refreshes membership only when that path could
 * move it (namedEventMayMoveMembership); a write the compiler never reads costs
 * no listing. Neither does a file the current program emits (`outputFiles`), as
 * tsc's watch passes over the files its program emitted: the build writes them,
 * and a listing after every build bought nothing (samchon/ttsc#1954).
 *
 * On Windows and Linux, a named `change` of an untracked file that still exists
 * lists only when the name rules would and the file changed since the listing
 * behind the current membership started (`listedAsItIs`). Their backends,
 * ReadDirectoryChangesW and inotify through `fs.watch`, deliver an entry's
 * appearance, removal or move as `rename`, and a merged notification keeps one,
 * so a bare `change` names content or metadata. Windows updates a file's
 * last-access time when a process reads it and reports that as `change`: one
 * compiler reading the files a sibling project's watch covers made that watch
 * list its whole Program again, project after project (samchon/ttsc#2015,
 * samchon/ttsc#2018). A read moves neither the modification nor the change
 * time, while a write, a copy and a permission change move the change time, so
 * every real change still lists as before, including one to a file a build
 * imported and then threw before reporting. A `change` of a directory lists on
 * Linux, whose per-directory backend hears its entries no other way, and not on
 * Windows, whose recursive backend reports them. macOS keeps the name rules:
 * its FSEvents stream can report a file copied in as `change`, and other
 * platforms' backends are not known to separate the two.
 *
 * Native case observations belong to `identities`, shared with the caller's
 * reconciliation or created fresh here. An exact indexed member is preferred; a
 * missing key conservatively routes eligible lexical aliases without merging
 * stored members. `platform` controls rearming, not filesystem case policy.
 *
 * @evidence contracts/common.md#principled-implementation A named tracked survivor is a content candidate; absent localization requires conservative coverage and membership refresh, while POSIX inode replacement additionally rearms per-file watches. A named untracked path refreshes membership when it holds members, is a directory a backend may not descend into, or carries a name the compiler or a member-proven mapper can read; an output the current program emits is not one, as in tsc's watch. On Windows and Linux, whose backends report structure as rename, a content event of an untracked file refreshes only when its modification or change time is at or after, or within the file time's granularity slack before (`changedBeforeRead`), the start of the listing behind the current membership, since a read moves neither time and every write moves the change time; a Windows directory's content event lists nothing because its recursive backend reports the entries; macOS can report a copy as change, so other platforms keep the name rules.
 * @evidence contracts/common.md#clear-and-simple-design Candidate selection precedes independent refresh/rearm policy with no backend-timing simulation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Actual tracked membership and existence qualify candidates instead of treating every notification as an edit or guessing missing filenames.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain directory-only events, replacement and unnamed notifications following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation The identity context selects path grammar and compatible indexes. The event platform selects backend policy; lexical key and conservative fallback matching use native parent-directory case observations, retaining sensitive and unknown names as distinct stored inputs.
 * @evidence contracts/performance.md#efficient-algorithms An indexed surviving hit avoids F-member traversal after delegated lexical key work. With an optional caller-owned `trackedIndex`, untracked ASCII events avoid scanning F tracked members for alias matching, ancestor containment, member-free output checks and extension lookup, checking only indexed ASCII buckets plus non-ASCII entries; without it, non-hit branches fall back to scanning F borrowed values. `namedEventMayMoveMembership` runs at most once per event, and `createdDirectory` tests directory kind before membership rules. One transaction shares repeated case observations and lexical key prefixes within the decision.
 * @evidence contracts/performance.md#reuse-equivalent-work The supplied reconciliation context shares equivalent parent-directory capability observations across key construction and candidate classification, and an optional caller-owned `trackedIndex` reuses pre-indexed tracked-file lookup tables across events for one immutable membership; standalone decisions start fresh observations rather than historical case assumptions.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The planner borrows tracked membership and any optional caller-owned index, returning invocation-local candidates without retaining a watcher, historical event population or independent resident cache.
 */
export function planCompilerDirectoryWatchEvent(input: {
  changed?: string;
  /**
   * When an existing path's content or metadata last changed, in epoch
   * milliseconds; absent, content events fall to the name rules.
   */
  contentChangedAt?(location: string): number | undefined;
  event: string;
  exists(location: string): boolean;
  /**
   * Whether an existing path is a directory; absent, every existing untracked
   * path refreshes membership, the conservative answer.
   */
  isDirectory?(location: string): boolean;
  /**
   * What an existing directory holds now (`inspectCreatedDirectory`); absent,
   * every directory that may need a listing gets one.
   */
  inspectDirectory?(
    location: string,
    extensions: ReadonlySet<string>,
    mapped?: readonly string[],
  ): { directories: string[]; holds: boolean };
  identities?: ProjectInputPathIdentityContext;
  location: string;
  /**
   * Suffixes the configured content mappers admit, in lower case. A current
   * member shows an admitted extension only after its first file was listed.
   */
  mapped?: readonly string[];
  /** The files the current program emits, keyed as `trackedFiles` is. */
  outputFiles?: ReadonlyMap<string, string>;
  /**
   * Output directories and files the options fix, such as `outDir`. The
   * compiler excludes them from its roots, so nothing created below one that
   * holds no member moves membership.
   */
  outputs?: Iterable<string>;
  platform: NodeJS.Platform;
  /**
   * When the earliest compiler listing behind the current membership started,
   * in epoch milliseconds; absent, content events fall to the name rules.
   */
  readSince?: number;
  trackedFiles: ReadonlyMap<string, string>;
  /** Optional caller-owned index of `trackedFiles` for O(1) untracked rejection. */
  trackedIndex?: CompilerTrackedFilesIndex.Index;
}): CompilerDirectoryWatchEventPlan {
  const identities =
    input.identities ??
    createProjectInputPathIdentityContext({ throwOnRealpathError: false });
  if (input.trackedIndex && input.trackedIndex.platform !== identities.platform)
    input = { ...input, trackedIndex: undefined };
  const tracked =
    input.changed === undefined
      ? undefined
      : input.trackedFiles.get(WatchPaths.pathKey(input.changed, identities));
  const candidates =
    input.changed === undefined
      ? [...input.trackedFiles.values()].filter(
          (file) =>
            input.exists(file) &&
            identities.lexicalIsWithin(input.location, file),
        )
      : tracked !== undefined && input.exists(tracked)
        ? [tracked]
        : matchingTrackedCandidates(input, identities);
  if (input.changed === undefined) {
    return {
      changes: candidates,
      rearm: input.platform === "win32" ? [] : candidates,
      refresh: true,
    };
  }
  if (candidates.length === 0) {
    const changed = resolveFilesystemPath(input.changed, identities.platform);
    const pathApi = identities.platform === "win32" ? path.win32 : path.posix;
    const mayMove = namedEventMayMoveMembership(
      input,
      identities,
      changed,
      pathApi,
    );
    if (!mayMove) return { changes: [], rearm: [], refresh: false };
    const directory = createdDirectory(input, identities, changed, pathApi);
    if (directory !== undefined)
      return {
        changes: [],
        ...(directory.holds ? {} : { observe: directory.directories }),
        rearm: [],
        refresh: directory.holds,
      };
    return {
      changes: [],
      rearm: [],
      refresh: true,
    };
  }
  if (input.platform === "win32") {
    return { changes: candidates, rearm: [], refresh: false };
  }
  if (input.event === "rename") {
    return { changes: candidates, rearm: candidates, refresh: false };
  }
  return { changes: candidates, rearm: [], refresh: false };
}

/**
 * Find tracked files that lexically match `input.changed` when the exact
 * `trackedFiles` key missed (e.g. unknown case policy or non-ASCII alias).
 */
function matchingTrackedCandidates(
  input: Parameters<typeof planCompilerDirectoryWatchEvent>[0],
  identities: ProjectInputPathIdentityContext,
): string[] {
  const changed = input.changed!;
  const index = input.trackedIndex;
  if (index !== undefined) {
    const normalized = resolveFilesystemPath(changed, identities.platform);
    if (CompilerTrackedFilesIndex.isAscii(normalized)) {
      const candidates: string[] = [];
      const exact = index.byLower.get(normalized.toLowerCase());
      if (exact !== undefined) {
        for (const file of exact) {
          if (identities.lexicalMatches(file, changed) && input.exists(file))
            candidates.push(file);
        }
      }
      for (const file of index.nonAscii) {
        if (identities.lexicalMatches(file, changed) && input.exists(file))
          candidates.push(file);
      }
      return candidates;
    }
  }
  return [...input.trackedFiles.values()].filter(
    (file) => identities.lexicalMatches(file, changed) && input.exists(file),
  );
}

/** Whether any tracked file lies at or beneath `directory`, compared lexically. */
function holdsTrackedMember(
  input: Parameters<typeof planCompilerDirectoryWatchEvent>[0],
  identities: ProjectInputPathIdentityContext,
  directory: string,
): boolean {
  const index = input.trackedIndex;
  if (index !== undefined) {
    const normalized = resolveFilesystemPath(directory, identities.platform);
    if (CompilerTrackedFilesIndex.isAscii(normalized)) {
      const lower = normalized.toLowerCase();
      if (!index.ancestorLowers.has(lower)) {
        for (const file of index.nonAscii) {
          if (identities.lexicalIsWithin(directory, file)) return true;
        }
        return false;
      }
    }
  }
  for (const file of input.trackedFiles.values())
    if (identities.lexicalIsWithin(directory, file)) return true;
  return false;
}

/**
 * What a directory the event named holds, when it holds no tracked member and
 * its backend may hear its entries no other way. A created directory listed the
 * whole Program even when the compiler could read nothing in it, and tools
 * create such directories while a session runs (samchon/ttsc#1973). An entry of
 * `@types` is a type directive by its name alone, so it keeps the listing.
 */
function createdDirectory(
  input: Parameters<typeof planCompilerDirectoryWatchEvent>[0],
  identities: ProjectInputPathIdentityContext,
  changed: string,
  pathApi: typeof path,
): { directories: string[]; holds: boolean } | undefined {
  if (
    input.inspectDirectory === undefined ||
    pathApi.basename(pathApi.dirname(changed)) === "@types" ||
    input.isDirectory?.(changed) !== true
  )
    return undefined;
  if (holdsTrackedMember(input, identities, changed)) return undefined;
  const extensions =
    input.trackedIndex?.extensions ??
    new Set(
      [...input.trackedFiles.values()].map((file) =>
        pathApi.extname(file).toLowerCase(),
      ),
    );
  return input.inspectDirectory(changed, extensions, input.mapped);
}

/**
 * Whether a named event for an untracked path can move compiler membership, so
 * that only it pays for a whole-Program listing (#1865).
 *
 * The compiler admits a root or a resolution only for a source, declaration,
 * JavaScript or JSON name (`package.json` and configs included), or for an
 * extension a content mapper already admitted, which a current member shows. A
 * path holding tracked members can drop them. A directory can hold files the
 * compiler would read; on the recursive Windows and macOS backends its entries
 * report events of their own, so only a directory moved in or out (`rename`)
 * needs the listing there, while a per-directory backend lists for any
 * directory event. A file the current program emits, or any path below a
 * member-free output directory, leaves membership as it was unless it is a
 * member, as does every other named path the compiler never reads, such as a
 * log or a lock file.
 *
 * On Windows and Linux, a `change` of a file that still exists and has not
 * changed since the listing behind the current membership started was a read,
 * which the listing already saw (`listedAsItIs`); a changed one keeps the name
 * rules below. A Linux directory's `change` lists, since its per-directory
 * backend hears its entries no other way; the recursive Windows backend reports
 * a member-holding directory's entries itself. Other platforms keep the name
 * rules below.
 */
function namedEventMayMoveMembership(
  input: Parameters<typeof planCompilerDirectoryWatchEvent>[0],
  identities: ProjectInputPathIdentityContext,
  changed: string,
  pathApi: typeof path,
): boolean {
  const content =
    input.event === "change" &&
    (input.platform === "win32" || input.platform === "linux") &&
    input.isDirectory !== undefined &&
    input.exists(changed);
  if (content && input.isDirectory!(changed)) return input.platform === "linux";
  if (holdsTrackedMember(input, identities, changed)) return true;
  if (input.outputFiles?.has(WatchPaths.pathKey(changed, identities)))
    return false;
  if (belowMemberFreeOutput(input, identities, changed)) return false;
  // A content event of a file unchanged since the listing behind membership
  // started was a read: the listing saw it as it is.
  if (content && listedAsItIs(input, changed)) return false;
  if (input.exists(changed)) {
    // A caller that cannot tell directories apart gets the listing.
    if (input.isDirectory === undefined) return true;
    if (input.isDirectory(changed))
      return (
        input.event === "rename" ||
        (input.platform !== "win32" && input.platform !== "darwin")
      );
  }
  const index = input.trackedIndex;
  return compilerMayReadName(
    pathApi.basename(changed),
    index !== undefined
      ? (extension) => index.extensions.has(extension)
      : (extension) => {
          for (const file of input.trackedFiles.values())
            if (pathApi.extname(file).toLowerCase() === extension) return true;
          return false;
        },
    input.mapped,
  );
}

/**
 * Whether `changed` lies below an option-fixed output that holds no member. An
 * `outDir` that holds the sources, such as `.`, still lets a created source
 * move membership.
 */
function belowMemberFreeOutput(
  input: Parameters<typeof planCompilerDirectoryWatchEvent>[0],
  identities: ProjectInputPathIdentityContext,
  changed: string,
): boolean {
  if (input.outputs === undefined) return false;
  for (const output of input.outputs) {
    if (!identities.lexicalIsWithin(output, changed)) continue;
    if (!holdsTrackedMember(input, identities, output)) return true;
  }
  return false;
}

/**
 * Whether the compiler listing behind the current membership read `location` as
 * it is now: its content and metadata last changed before that listing started
 * (#2018).
 *
 * Windows updates a file's last-access time when a process reads it and reports
 * that as `change`, so the first compiler to read the `package.json` files
 * below `node_modules` made the watch list its whole Program again. A write
 * moves the modification and change times; a read moves neither. The comparison
 * keeps the slack of the file time's granularity (`changedBeforeRead`), so a
 * write just before the listing still lists.
 */
function listedAsItIs(
  input: Parameters<typeof planCompilerDirectoryWatchEvent>[0],
  location: string,
): boolean {
  if (input.readSince === undefined || input.contentChangedAt === undefined)
    return false;
  return changedBeforeRead(input.contentChangedAt(location), input.readSince);
}

/**
 * Whether a path whose content or metadata last changed at `changedAt` was read
 * as it is by a read that started at `since`, both in epoch milliseconds.
 *
 * File times are as coarse as their filesystem records them, so a write just
 * after the read started can carry an earlier time. A time of whole seconds may
 * come from FAT's two-second or another filesystem's one-second granularity,
 * and keeps two seconds of slack. A time with a sub-second part proves a finer
 * one; its slack covers only the coarse kernel clock some filesystems stamp
 * with. Both times come from the same clock, which a filesystem served by
 * another machine with a skewed clock does not guarantee.
 *
 * @evidence contracts/common.md#principled-implementation The slack follows the granularity the file time itself shows; every time that cannot prove the read saw it answers that it changed.
 * @evidence contracts/common.md#clear-and-simple-design One comparison serves every caller deciding from a read's start.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No platform or filesystem name decides the slack; a time that cannot prove the read saw the write keeps the coarse slack.
 * @evidence contracts/common.md#meaningful-documentation The comment states both slacks, what selects them and the shared-clock assumption.
 * @evidence contracts/portability.md#os-neutral-implementation Granularity is read from the time, not assumed from the platform.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A constant comparison.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A constant comparison.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
 */
export function changedBeforeRead(
  changedAt: number | undefined,
  since: number,
): boolean {
  if (changedAt === undefined) return false;
  const slack =
    changedAt % 1_000 === 0
      ? COARSE_FILE_TIME_SLACK_MS
      : FINE_FILE_TIME_SLACK_MS;
  return changedAt < since - slack;
}

/** The coarsest file-time granularity a supported filesystem records (FAT). */
const COARSE_FILE_TIME_SLACK_MS = 2_000;

/** How far a coarse kernel clock can lag the one a read's start comes from. */
const FINE_FILE_TIME_SLACK_MS = 100;
