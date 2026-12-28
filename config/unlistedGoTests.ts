import { posix } from "node:path";

/**
 * Find the Go tests that no listed pattern reaches.
 *
 * `go test` runs only what it is given and says nothing about a test file in
 * another folder. A pattern names one folder, or with `/...` also every folder
 * below it.
 *
 * @param files Tracked paths of Go tests, with forward slashes on every system.
 * @param patterns Package patterns from the root of the repository.
 * @returns The tests that would never run, in the order of `files`.
 */
export function unlistedGoTests(
  files: readonly string[],
  patterns: readonly string[],
): string[] {
  const folders = new Set<string>();
  const trees: string[] = [];
  for (const pattern of patterns) {
    const folder = posix.normalize(pattern);
    if (folder.endsWith("/...")) trees.push(folder.slice(0, -"...".length));
    else folders.add(folder);
  }
  return files.filter(
    (file) =>
      !folders.has(posix.dirname(file)) &&
      !trees.some((tree) => file.startsWith(tree)),
  );
}
