import { posix } from "node:path";

/**
 * Find each tested bridge module once (#3455). Git lists repository paths
 * with forward slashes on every platform. A Go package pattern stops at the
 * next go.mod, so each test belongs to its nearest enclosing module.
 *
 * @param files Tracked paths including bridge manifests and unit tests.
 * @returns Directories for independent Go invocations outside go.work.
 */
export function goBridgeTestModules(files: readonly string[]): string[] {
  const modules = new Set<string>();
  const tests = new Set<string>();
  for (const file of files) {
    if (!file.startsWith("packages/ttsc/bridge/")) continue;
    if (file.endsWith("/go.mod")) modules.add(posix.dirname(file));
    else if (file.endsWith("_test.go")) tests.add(posix.dirname(file));
  }
  const selected = new Set<string>();
  for (let directory of tests) {
    while (directory !== "." && !modules.has(directory))
      directory = posix.dirname(directory);
    // The main ttsc pattern already includes packages outside nested modules.
    if (directory !== ".") selected.add(directory);
  }
  return [...selected];
}
