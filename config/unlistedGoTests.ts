import { posix } from "node:path";

/**
 * Find the Go tests that no listed pattern reaches.
 *
 * `go test` runs only what it is given and says nothing about a test file in
 * another folder. A pattern names one folder, or with `/...` also every folder
 * below it within the same Go module.
 *
 * @param files Tracked paths of Go tests, with forward slashes on every system.
 * @param patterns Package patterns from the root of the repository.
 * @param modules Directories of Go modules (`go.mod` parents) that stop `/...`.
 * @returns The tests that would never run, in the order of `files`.
 */
export function unlistedGoTests(
  files: readonly string[],
  patterns: readonly string[],
  modules: readonly string[] = [],
): string[] {
  const moduleSet = new Set(modules.map((folder) => posix.normalize(folder)));
  const folders = new Set<string>();
  const trees: { prefix: string; module: string | undefined }[] = [];
  for (const pattern of patterns) {
    const folder = posix.normalize(pattern);
    if (folder.endsWith("/...")) {
      const base = folder.slice(0, -"/...".length);
      trees.push({
        prefix: `${base}/`,
        module: ownerModule(base, moduleSet),
      });
    } else if (folder === "...") {
      trees.push({ prefix: "", module: ownerModule(".", moduleSet) });
    } else {
      folders.add(folder);
    }
  }
  return files.filter((file) => {
    const dir = posix.dirname(file);
    if (folders.has(dir)) return false;
    const module = ownerModule(dir, moduleSet);
    return !trees.some(
      (tree) => file.startsWith(tree.prefix) && tree.module === module,
    );
  });
}

function ownerModule(
  folder: string,
  modules: ReadonlySet<string>,
): string | undefined {
  if (modules.size === 0) return undefined;
  let current = posix.normalize(folder);
  for (;;) {
    if (modules.has(current)) return current;
    const parent = posix.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}
