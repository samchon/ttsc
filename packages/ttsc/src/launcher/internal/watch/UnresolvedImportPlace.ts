import { WatchFileSnapshot } from "./WatchFileSnapshot";
import { WatchPaths } from "./WatchPaths";
import { physicalPathOf } from "./physicalPathOf";

/**
 * One place the compiler looked at while it failed to load an import, whose
 * change can make the import resolve otherwise: a file or a directory that did
 * not exist, or a manifest it read, with the metadata it had.
 *
 * A `found` file existed. The import ended at it, but the Program holds no such
 * file, as with JavaScript without declarations. No member tells when it goes.
 *
 * A `link` was passed on the way to another place and led to `target`. The
 * place can answer otherwise once the link leads elsewhere, though nothing
 * changes where it led (samchon/ttsc#2906).
 *
 * @evidence contracts/common.md#principled-implementation Each kind names the observation the compiler made, so a change is that observation answered differently.
 * @evidence contracts/common.md#clear-and-simple-design One tagged record crosses the listing thread and serves one predicate.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A directory never stands for a missing file of the same name, nor the other way around, and only the absence of a found file counts, never its content.
 * @evidence contracts/common.md#meaningful-documentation The summary states what each kind records.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The type holds a native path and executes nothing.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The type chooses no algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type grants no reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type acquires nothing.
 */
export type UnresolvedImportPlace =
  | { kind: "directory" | "file" | "found"; path: string }
  | { kind: "link"; path: string; target: string }
  | { kind: "manifest"; path: string; stamp: string };

export namespace UnresolvedImportPlace {
  /**
   * Whether the place no longer answers as the compiler found it.
   *
   * @evidence contracts/common.md#principled-implementation Existence is asked as the compiler asks it, following links and by kind; a link compares where it leads, and a manifest its metadata and owner.
   * @evidence contracts/common.md#clear-and-simple-design One predicate serves the check after an event and the one after an answer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An event's name alone never decides.
   * @evidence contracts/common.md#meaningful-documentation The summary states the question.
   * @evidence contracts/portability.md#os-neutral-implementation Node's stat answers on every platform.
   * @evidence contracts/performance.md#efficient-algorithms One stat or one resolution per place.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The question is about the present state.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept.
   */
  export function moved(place: UnresolvedImportPlace): boolean {
    switch (place.kind) {
      case "directory":
        return WatchPaths.isDirectory(place.path);
      case "file":
        return WatchFileSnapshot.stat(place.path)?.isFile() === true;
      case "found":
        return WatchFileSnapshot.stat(place.path)?.isFile() !== true;
      case "link":
        return physicalPathOf(place.path) !== place.target;
      case "manifest":
        return stamp(place.path) !== place.stamp;
    }
  }

  /**
   * A manifest's metadata and owner, or empty text for an absent one.
   *
   * @evidence contracts/common.md#principled-implementation It is the metadata stamp every scan of the watch compares.
   * @evidence contracts/common.md#clear-and-simple-design One text is comparable across threads.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The size alone never stands for a file.
   * @evidence contracts/common.md#meaningful-documentation The summary states the absent case.
   * @evidence contracts/portability.md#os-neutral-implementation Native stat fields are used as reported.
   * @evidence contracts/performance.md#efficient-algorithms One stat.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The state is read anew.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept.
   */
  export function stamp(manifest: string): string {
    const stats = WatchFileSnapshot.stat(manifest);
    if (stats === undefined) return "";
    const { content, owner } = WatchFileSnapshot.stamp(stats, "");
    return `${content}/${owner}`;
  }
}
