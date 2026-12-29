import path from "node:path";

import type { IArtifactDirectory } from "./IArtifactDirectory";

/**
 * What a path or glob that a publisher declares can name.
 *
 * The publisher matches its own globs. This reads only their fixed text, so
 * every answer here is a stated superset of the publisher's.
 *
 * @evidence contracts/common.md#principled-implementation Only the text a pattern fixes is read, and an answer may err by accepting too much, never by missing a file.
 * @evidence contracts/common.md#clear-and-simple-design The inputs and the freshness of a publication read patterns through this one owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The publisher's glob dialect is not reimplemented.
 * @evidence contracts/common.md#meaningful-documentation Native prose states who matches and in which direction these answers err.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The namespace groups its functions; each one that reads a native path answers for it.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Each function owns its work; the namespace groups them.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pattern text is read where it is used; the publication owns reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The functions retain nothing.
 */
export namespace ArtifactPattern {
  /**
   * A declared path resolved against the project root.
   *
   * @evidence contracts/common.md#principled-implementation An absolute path stays the publisher's own, and a relative one starts at the root its snapshot names.
   * @evidence contracts/common.md#clear-and-simple-design One rule places every declared path.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The process directory never takes the root's place.
   * @evidence contracts/common.md#meaningful-documentation The headline states the base of a relative path.
   * @evidence contracts/portability.md#os-neutral-implementation Node's path module decides what is absolute on the running system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One test and at most one join.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A resolved path is the caller's to keep.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It returns a string.
   */
  export function absolute(target: string, cwd: string): string {
    return path.isAbsolute(target) ? target : path.join(cwd, target);
  }

  /**
   * A path with forward slashes and without case. Upper case, because the lower
   * case of a final sigma depends on its neighbors, and a part of a path has to
   * read as it does within the whole.
   *
   * @evidence contracts/common.md#principled-implementation Both sides of a comparison pass through it, so slash direction and letter case cannot part one path from itself.
   * @evidence contracts/common.md#clear-and-simple-design One spelling serves the ends of a pattern and the files compared with them.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Two files that differ by case alone compare equal, which accepts too much and never too little.
   * @evidence contracts/common.md#meaningful-documentation Native prose states why the case goes up rather than down.
   * @evidence contracts/portability.md#os-neutral-implementation A case-insensitive file system cannot hide a change, and both slashes read alike.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Linear in one path.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller keeps the spelling it compares repeatedly.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It returns a string.
   */
  export function comparable(file: string): string {
    return file.replaceAll("\\", "/").toUpperCase();
  }

  /**
   * Accept every path a pattern can match, by its text around the wildcards.
   * The path is given in its `comparable` spelling.
   *
   * @evidence contracts/common.md#principled-implementation A path that a pattern matches starts with the text before its first wildcard and ends with the text after its last one.
   * @evidence contracts/common.md#clear-and-simple-design One predicate per pattern, a plain comparison for a pattern without wildcards.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The comparison is a stated superset of the publisher's dialect, not a second implementation of it.
   * @evidence contracts/common.md#meaningful-documentation Native prose states what is compared and in which spelling.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation It compares spellings that `comparable` made alike on every system.
   * @evidence contracts/performance.md#efficient-algorithms The pattern is read once, and each path costs two comparisons.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller keeps the predicate for its paths.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The predicate holds two strings.
   */
  export function matcher(pattern: string): (file: string) => boolean {
    const text = comparable(pattern);
    const magic = text.search(GLOB_MAGIC);
    if (magic < 0) return (file) => file === text;
    const head = text.slice(0, magic);
    const end = fixedEnd(text);
    return (file) => file.startsWith(head) && file.endsWith(end);
  }

  /**
   * The directory a declared pattern makes worth walking, or `null` when the
   * pattern names one path and should simply be stated.
   *
   * Two readings have to be right here, and both are cheap to get wrong. A
   * pattern carrying no wildcard is a path, not a tree: watching its parent
   * instead would state every sibling on every request to learn about the one
   * file that was declared. A bare filename wildcard stays shallow; globstar or
   * a wildcard directory component requires descent from the fixed prefix.
   *
   * A pattern that ends in fixed text matches no path that ends otherwise, so
   * the files beside its documents do not count (samchon/ttsc#2797).
   *
   * @evidence contracts/common.md#principled-implementation Literal paths remain individual inputs; wildcard paths use their fixed directory prefix, descend when remaining path components can contain matched files, and count the paths that share their fixed end.
   * @evidence contracts/common.md#clear-and-simple-design A single fixed-prefix calculation, descent decision and fixed end produce the directory descriptor consumed by fingerprinting.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Descent is not inferred solely from globstar, which would miss wildcard directory components followed by a filename. The sidecar's glob dialect is not reimplemented; the fixed end selects a stated superset of it.
   * @evidence contracts/common.md#meaningful-documentation Native prose documents literal paths, bare wildcards, wildcard-directory descent and the fixed end.
   * @evidence contracts/performance.md#efficient-algorithms Pattern scanning is linear in pattern length and avoids directory traversal at selection time; a bare filename wildcard keeps the walk shallow.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work This pure descriptor calculation has no cross-request producer or validation coordinator; publication owns reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned descriptor transfers to its caller and owns no handle or retained task.
   * @evidence contracts/portability.md#os-neutral-implementation Both slash forms are recognized at the native-path boundary and relative roots resolve through Node path APIs.
   */
  export function watched(
    pattern: string,
    cwd: string,
  ): IArtifactDirectory | null {
    if (pattern.search(GLOB_MAGIC) < 0) return null;
    const magic = pattern.search(GLOB_MAGIC);
    const end = fixedEnd(pattern);
    return {
      path: globRoot(pattern, cwd),
      recursive: pattern.includes("**") || /[/\\]/u.test(pattern.slice(magic)),
      ...(end === "" ? {} : { ends: [end] }),
    };
  }
}

/** Wildcards a pattern may use; a pattern with none of them names one path. */
const GLOB_MAGIC = /[*?[{]/u;

/**
 * The upper-case text that the name of every path a wildcard pattern matches
 * ends with, empty when the pattern fixes none.
 *
 * Text beside a class or an alternative is no fixed end, and a backslash
 * separates or escapes. A folder after the last wildcard is left out, because a
 * pattern can spell it otherwise than the path.
 */
function fixedEnd(pattern: string): string {
  const tail = pattern.slice(
    Math.max(
      pattern.lastIndexOf("*"),
      pattern.lastIndexOf("?"),
      pattern.lastIndexOf("/"),
    ) + 1,
  );
  return /[[\]{}()|,\\]/u.test(tail) ? "" : ArtifactPattern.comparable(tail);
}

/**
 * The fixed directory prefix of a glob, which is what there is to walk.
 *
 * A pattern with no directory part at all names the project root, which is the
 * one reading that keeps a bare `*.md` from being walked as though it were a
 * directory named `*.md`.
 */
function globRoot(pattern: string, cwd: string): string {
  const magic = pattern.search(GLOB_MAGIC);
  const head = magic < 0 ? pattern : pattern.slice(0, magic);
  const slash = Math.max(head.lastIndexOf("/"), head.lastIndexOf("\\"));
  const root =
    slash < 0
      ? ""
      : head.slice(0, Math.max(slash, path.parse(head).root.length));
  return root === "" ? cwd : ArtifactPattern.absolute(root, cwd);
}
