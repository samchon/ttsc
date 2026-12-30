import { LocalEntryTimes } from "./LocalEntryTimes";
import type { UnresolvedImportPlace } from "./UnresolvedImportPlace";
import { importsLostSince } from "./importsLostSince";
import { runCompilerListing } from "./runCompilerListing";
import { unresolvedImportPlaces } from "./unresolvedImportPlaces";

/**
 * Ask the native compiler where it looked for the imports it cannot resolve.
 *
 * The compiler reports its resolution on request (`--traceResolution`), in
 * English whatever the project's locale; `unresolvedImportPlaces` reads the
 * places from it (samchon/ttsc#2231).
 *
 * The call loads the whole Program and blocks its thread until the compiler
 * exits; `locateUnresolvedImportsInWorker` runs it on a thread of its own.
 *
 * @param list Answers in place of the installed compiler.
 * @param built What the build before this question left unresolved, and when it
 *   began.
 * @returns The files of the Program this run loaded, those an import may have
 *   lost since that build (`importsLostSince`), and the places.
 * @evidence contracts/common.md#principled-implementation The files and the places come from one run, and the time it began decides what it may have missed.
 * @evidence contracts/common.md#clear-and-simple-design The listing owns the compiler's invocation and the trace reader owns the places; this function joins them.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The locale is pinned instead of guessed, and a failed run throws.
 * @evidence contracts/common.md#meaningful-documentation The prose states what is asked and the cost of a call.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The listing and the trace reader own every native path and process.
 * @evidence contracts/performance.md#efficient-algorithms One compiler process and one pass over its lines.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller asks again only when the unresolved imports changed.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The trace is dropped once its places are returned.
 */
export function locateUnresolvedImports(
  project: Parameters<typeof runCompilerListing>[0],
  options: Parameters<typeof runCompilerListing>[1],
  list: typeof runCompilerListing = runCompilerListing,
  built?: { report: string; startedAt: number },
): { files: string[]; places: UnresolvedImportPlace[] } {
  const since = Date.now();
  const { files, lines } = list(project, options, [
    "--traceResolution",
    "true",
    "--locale",
    "en",
  ]);
  const times = LocalEntryTimes.ofProject(project.root);
  return {
    files:
      built === undefined
        ? files
        : [
            ...files,
            ...importsLostSince(lines, built.report, built.startedAt, times),
          ],
    places: unresolvedImportPlaces(
      lines,
      project.root,
      since,
      files,
      options.compilerArgsCwd,
      times,
    ),
  };
}
