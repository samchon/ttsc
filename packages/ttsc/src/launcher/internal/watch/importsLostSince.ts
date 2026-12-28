import path from "node:path";

import { isNetworkFolder } from "../../../internal/pathIdentity/keepDrive";
import { LocalEntryTimes } from "./LocalEntryTimes";
import { WatchFileSnapshot } from "./WatchFileSnapshot";
import { WatchPaths } from "./WatchPaths";
import { changedBeforeRead } from "./planCompilerDirectoryWatchEvent";

/**
 * Find what an import may have lost between a build and the listing after it.
 *
 * Nothing is reported for an untyped import while its JavaScript stands, unless
 * `noImplicitAny` asks for it. When that file goes before the listing runs, the
 * listing takes it for one that was always missing. The build would have
 * reported that.
 *
 * So an import counts that the listing cannot resolve and the build did not
 * report, if the place it was looked for in changed since the build began. A
 * source the compiler does not check reports no import, and one of its own can
 * be named here without having been found. The caller therefore asks once.
 *
 * @param lines The English `--traceResolution` output, trimmed.
 * @param report What the build could not resolve (`unresolvedImportsOf`).
 * @param startedAt When that build began.
 * @param times Gives the time of a directory by the clock of this computer. The
 *   default asks no server for its clock. It takes a directory of a network
 *   drive that changed within a day for changed, which costs at most the one
 *   question more.
 * @returns The missing files and directories, in the compiler's order. A
 *   missing `node_modules` is none, since the compiler looks for one
 *   everywhere.
 * @evidence contracts/common.md#principled-implementation Two answers of the compiler about one import are compared, and the directory's own time tells whether anything can have moved between them.
 * @evidence contracts/common.md#clear-and-simple-design One pass over the trace; what follows from a lost file stays with the caller.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No resolution rule is repeated, and the message is searched for the import's own text, never for a sentence of one language.
 * @evidence contracts/common.md#meaningful-documentation The prose states why the build's silence is evidence and where it is not.
 * @evidence contracts/portability.md#os-neutral-implementation Reported paths become native spellings through path.resolve, and the slack of the comparison follows the time itself.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the lines, and one time per directory that was looked in for a silent import.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each trace is read once.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the returned paths outlive the call.
 */
export function importsLostSince(
  lines: readonly string[],
  report: string,
  startedAt: number,
  times: LocalEntryTimes = new LocalEntryTimes(isNetworkFolder),
): string[] {
  const reported = new Map<string, string[]>();
  for (const [, file, message] of report.matchAll(/^(.*)\0\d+\0(.*)$/gm)) {
    const key = path.resolve(file!);
    const messages = reported.get(key);
    if (messages === undefined) reported.set(key, [message!]);
    else messages.push(message!);
  }
  const changed = new Map<string, boolean>();
  const directories = new Map<string, boolean>();
  const lost = new Set<string>();
  let section: { from: string; name: string; missing: string[] } | undefined;
  for (const line of lines) {
    const start = /^=+ Resolving module '(.*)' from '(.+)'\. =+$/.exec(line);
    if (start !== null) {
      section = { from: start[2]!, name: start[1]!, missing: [] };
      continue;
    }
    if (section === undefined) continue;
    const missing =
      /^(?:File|Directory) '(.+)' does not exist(?: according to earlier cached lookups|, skipping all lookups in it)?\.$/.exec(
        line,
      );
    if (missing !== null) {
      section.missing.push(path.resolve(missing[1]!));
      continue;
    }
    if (!/^=+ Module name '.*' was (?:not |successfully )resolved/.test(line))
      continue;
    const { from, name } = section;
    if (
      / was not resolved\. =+$/.test(line) &&
      !reported.get(path.resolve(from))?.some((text) => text.includes(name))
    )
      for (const location of section.missing) {
        // What went may be a directory above it.
        let step = location;
        while (!isDirectory(path.dirname(step))) step = path.dirname(step);
        if (path.basename(step) !== "node_modules" && moved(path.dirname(step)))
          lost.add(location);
      }
    section = undefined;
  }
  return [...lost];

  function isDirectory(location: string): boolean {
    let present = directories.get(location);
    if (present === undefined)
      directories.set(
        location,
        (present =
          WatchPaths.isDirectory(location) ||
          path.dirname(location) === location),
      );
    return present;
  }

  function moved(directory: string): boolean {
    let answer = changed.get(directory);
    if (answer === undefined)
      changed.set(
        directory,
        (answer = !changedBeforeRead(
          times.changedAt(
            directory,
            WatchFileSnapshot.changedAt(WatchFileSnapshot.stat(directory)),
          ),
          startedAt,
        )),
      );
    return answer;
  }
}
