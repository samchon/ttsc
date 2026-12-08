import path from "node:path";

import type { ProjectInputPathIdentityContext } from "../../../internal/pathIdentity/ProjectInputPathIdentityContext";
import { createProjectInputPathIdentityContext } from "../../../internal/pathIdentity/createProjectInputPathIdentityContext";
import type { CompilerDirectoryWatchEventPlan } from "./CompilerDirectoryWatchEventPlan";
import { ProjectInputWatchRules } from "./ProjectInputWatchRules";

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
 * not prove inode replacement. Windows has no per-file watchers here. A named
 * event for an untracked path refreshes membership only when that path could
 * move it (namedEventMayMoveMembership); a write the compiler never reads costs
 * no listing. Neither does a file the current program emits (`outputFiles`), as
 * tsc's watch passes over the files its program emitted: the build writes them,
 * and a listing after every build bought nothing (samchon/ttsc#1954).
 *
 * On Windows and Linux, a named `change` of an untracked path that still exists
 * moves no membership unless the compiler reads it as configuration (`.json`)
 * or it is a Linux directory, whose per-directory backend hears its entries no
 * other way. Their backends, ReadDirectoryChangesW and inotify through
 * `fs.watch`, deliver an entry's appearance, removal or move as `rename`, and a
 * merged notification keeps one, so a bare `change` names content or metadata
 * of a path outside the Program. Windows updates a file's last-access time when
 * a process reads it, which reaches the watch as `change`: one compiler reading
 * the files a sibling project's watch covers made that watch list its whole
 * Program again, project after project (samchon/ttsc#2015). macOS keeps the
 * name rules: its FSEvents stream reports a file copied in with an older birth
 * time (`cp -p`, Finder, an extracted archive) as `change`, and other
 * platforms' backends are not known to separate the two. A `.json` whose
 * content and metadata last changed more than two seconds of file-time slack
 * before the listing behind the current membership started was read by that
 * listing as it is, so its last-access event lists nothing either
 * (samchon/ttsc#2018). A caller whose last build threw before reporting its
 * membership asks for the name rules alone (`nameRulesOnly`), since that build
 * may have imported an untracked file.
 *
 * Native case observations belong to `identities`, shared with the caller's
 * reconciliation or created fresh here. An exact indexed member is preferred; a
 * missing key conservatively routes eligible lexical aliases without merging
 * stored members. `platform` controls rearming, not filesystem case policy.
 *
 * @evidence contracts/common.md#principled-implementation A named tracked survivor is a content candidate; absent localization requires conservative coverage and membership refresh, while POSIX inode replacement additionally rearms per-file watches. A named untracked path refreshes membership when it holds members, is a directory a backend may not descend into, or carries a name the compiler or a member-proven mapper can read; an output the current program emits is not one, as in tsc's watch. On Windows and Linux, whose backends report structure as rename, a content change of a surviving untracked path refreshes only for a `.json` configuration whose content or metadata changed after, or within two seconds of file-time slack before, the start of the listing behind the current membership, or for a Linux directory, since a read moves neither file time; macOS FSEvents can report a copy as change, so other platforms keep the name rules.
 * @evidence contracts/common.md#clear-and-simple-design Candidate selection precedes independent refresh/rearm policy with no backend-timing simulation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Actual tracked membership and existence qualify candidates instead of treating every notification as an edit or guessing missing filenames.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain directory-only events, replacement and unnamed notifications following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Platform selects backend handle rearming only; lexical key and conservative fallback matching use native parent-directory case observations, retaining sensitive and unknown names as distinct stored inputs.
 * @evidence contracts/performance.md#efficient-algorithms An indexed surviving hit avoids F-member traversal after delegated lexical key work. Other cases snapshot F borrowed values before filtering, so callbacks cannot change that traversal population; snapshot plus admitted arrays require O(F) references. Routing includes path/component/ancestor/case observations, key text and supplied existence callbacks; dimensions and native-query costs are uncapped. One transaction shares repeated case observations within the decision.
 * @evidence contracts/performance.md#reuse-equivalent-work The supplied reconciliation context shares equivalent parent-directory capability observations across key construction and candidate classification; standalone decisions start fresh observations rather than historical case assumptions.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The planner borrows tracked membership and returns invocation-local candidates, retaining no watcher, historical event population or independent resident cache.
 */
export function planCompilerDirectoryWatchEvent(input: {
  changed?: string;
  /**
   * When an existing path's content or metadata last changed, in epoch
   * milliseconds; absent, every `.json` content event lists.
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
   * Judge untracked paths by their names alone, as before samchon/ttsc#2015:
   * the caller cannot vouch that its membership includes everything the last
   * build read, because that build threw before reporting it.
   */
  nameRulesOnly?: boolean;
  platform: NodeJS.Platform;
  /**
   * When the earliest compiler listing behind the current membership started,
   * in epoch milliseconds; absent, every `.json` content event lists.
   */
  readSince?: number;
  trackedFiles: ReadonlyMap<string, string>;
}): CompilerDirectoryWatchEventPlan {
  const identities =
    input.identities ??
    createProjectInputPathIdentityContext({ throwOnRealpathError: false });
  const tracked =
    input.changed === undefined
      ? undefined
      : input.trackedFiles.get(identities.lexicalKey(input.changed));
  const candidates =
    input.changed === undefined
      ? [...input.trackedFiles.values()].filter(
          (file) =>
            input.exists(file) &&
            identities.lexicalIsWithin(input.location, path.resolve(file)),
        )
      : tracked !== undefined && input.exists(tracked)
        ? [tracked]
        : [...input.trackedFiles.values()].filter(
            (file) =>
              identities.lexicalMatches(file, input.changed!) &&
              input.exists(file),
          );
  if (input.changed === undefined) {
    return {
      changes: candidates,
      rearm: input.platform === "win32" ? [] : candidates,
      refresh: true,
    };
  }
  if (candidates.length === 0) {
    const directory = createdDirectory(input, identities);
    if (directory !== undefined)
      return {
        changes: [],
        ...(directory.holds ? {} : { observe: directory.directories }),
        rearm: [],
        refresh: directory.holds,
      };
    const refresh = namedEventMayMoveMembership(input, identities);
    const skippedByKind =
      !refresh &&
      input.nameRulesOnly !== true &&
      namedEventMayMoveMembership(
        { ...input, nameRulesOnly: true },
        identities,
      );
    return {
      changes: [],
      rearm: [],
      refresh,
      ...(skippedByKind ? { skippedByKind: true as const } : {}),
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
 * What a directory the event named holds, when it holds no tracked member and
 * its backend may hear its entries no other way. A created directory listed the
 * whole Program even when the compiler could read nothing in it, and tools
 * create such directories while a session runs (samchon/ttsc#1973). An entry of
 * `@types` is a type directive by its name alone, so it keeps the listing.
 */
function createdDirectory(
  input: Parameters<typeof planCompilerDirectoryWatchEvent>[0],
  identities: ProjectInputPathIdentityContext,
): { directories: string[]; holds: boolean } | undefined {
  const changed = path.resolve(input.changed!);
  if (
    input.inspectDirectory === undefined ||
    path.basename(path.dirname(changed)) === "@types" ||
    !namedEventMayMoveMembership(input, identities) ||
    input.isDirectory?.(changed) !== true
  )
    return undefined;
  for (const file of input.trackedFiles.values())
    if (identities.lexicalIsWithin(changed, path.resolve(file)))
      return undefined;
  return input.inspectDirectory(
    changed,
    new Set(
      [...input.trackedFiles.values()].map((file) =>
        path.extname(file).toLowerCase(),
      ),
    ),
    input.mapped,
  );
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
 * directory event. A file the current program emits leaves membership as it was
 * unless it is a member, as does every other named path the compiler never
 * reads, such as a log or a lock file.
 *
 * On Windows and Linux, a `change` of a path that still exists names its
 * content, not its place, so it moves membership only through a `.json` the
 * compiler reads as configuration, or through a Linux directory, whose
 * per-directory backend hears its entries no other way. The recursive Windows
 * backend reports the entries of a member-holding directory itself. A `.json`
 * the listing behind the current membership already read as it is moves nothing
 * either (`listedAsItIs`). Other platforms keep the name rules below.
 */
function namedEventMayMoveMembership(
  input: Parameters<typeof planCompilerDirectoryWatchEvent>[0],
  identities: ProjectInputPathIdentityContext,
): boolean {
  const changed = path.resolve(input.changed!);
  const content =
    input.event === "change" &&
    input.nameRulesOnly !== true &&
    (input.platform === "win32" || input.platform === "linux") &&
    input.isDirectory !== undefined &&
    input.exists(changed);
  if (content && input.isDirectory!(changed)) return input.platform === "linux";
  for (const file of input.trackedFiles.values())
    if (identities.lexicalIsWithin(changed, path.resolve(file))) return true;
  if (input.outputFiles?.has(identities.lexicalKey(changed))) return false;
  if (content)
    return (
      path.extname(changed).toLowerCase() === ".json" &&
      !listedAsItIs(input, changed)
    );
  if (input.exists(changed)) {
    // A caller that cannot tell directories apart gets the listing.
    if (input.isDirectory === undefined) return true;
    if (input.isDirectory(changed))
      return (
        input.event === "rename" ||
        (input.platform !== "win32" && input.platform !== "darwin")
      );
  }
  if (ProjectInputWatchRules.projectInputPathMayAffectProgram(changed))
    return true;
  const name = path.basename(changed).toLowerCase();
  if (input.mapped?.some((suffix) => name.endsWith(suffix))) return true;
  const extension = path.extname(changed).toLowerCase();
  if (extension === "") return false;
  for (const file of input.trackedFiles.values())
    if (path.extname(file).toLowerCase() === extension) return true;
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
 * moves the modification and change times; a read moves neither. The slack
 * covers the coarsest file-time granularity in use, FAT's two seconds, so a
 * write just before the listing still lists. The listing time and the file
 * times come from the same clock, which a filesystem served by another machine
 * with a skewed clock does not guarantee.
 */
function listedAsItIs(
  input: Parameters<typeof planCompilerDirectoryWatchEvent>[0],
  location: string,
): boolean {
  if (input.readSince === undefined || input.contentChangedAt === undefined)
    return false;
  const changedAt = input.contentChangedAt(location);
  return (
    changedAt !== undefined && changedAt < input.readSince - FILE_TIME_SLACK_MS
  );
}

/** The coarsest file-time granularity a supported filesystem records (FAT). */
const FILE_TIME_SLACK_MS = 2_000;
