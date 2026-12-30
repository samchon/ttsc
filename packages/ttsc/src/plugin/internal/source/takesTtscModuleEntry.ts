import path from "node:path";

/**
 * Whether an entry below a source directory belongs to the snapshot of ttsc's
 * own Go module. Every other source directory takes all of its entries here.
 *
 * A plugin can embed any file of its module, so its source is taken whole.
 * ttsc's package root is known: Go reads its manifest, its sums and the package
 * directories below, and its shims and bridges enter a build as modules of
 * their own. Taken whole, it brought the package's TypeScript, its compiled
 * JavaScript and a second copy of every shim into each cold build, and an edit
 * of one TypeScript file rebuilt every host (samchon/ttsc#2604).
 *
 * `walkPluginSource` asks this for the digest, the copy and the watch of a
 * directory. So the copy of the package root has the digest its build was keyed
 * on, and a watch follows no folder that no build reads.
 *
 * WARNING: a new top-level directory with Go packages must be named here, or no
 * host finds it.
 *
 * @param root The source directory.
 * @param relative The entry's native path relative to `root`.
 * @param ttscRoot The package root whose module is known.
 * @evidence contracts/common.md#principled-implementation The named entries are the ones the Go command can read of this module; its nested modules are replaced by their own copies in the generated workspace.
 * @evidence contracts/common.md#clear-and-simple-design One predicate narrows the one walk that the digest, the copy and the watch share.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only ttsc's own root is narrowed, whose contents this package controls; no name in a plugin's source is judged.
 * @evidence contracts/common.md#meaningful-documentation The prose states why the two kinds of source differ and what a new directory needs.
 * @evidence contracts/portability.md#os-neutral-implementation Native path functions split the entry and compare the root; a root spelled otherwise is taken whole by the digest, the copy and the watch alike.
 * @evidence contracts/performance.md#efficient-algorithms One path comparison for a foreign source, and one split for an entry of ttsc's root, whose other directories are then never entered.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The predicate computes nothing worth keeping.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The predicate retains nothing.
 */
export function takesTtscModuleEntry(
  root: string,
  relative: string,
  ttscRoot: string = TTSC_ROOT,
): boolean {
  if (relative === "" || path.resolve(root) !== ttscRoot) return true;
  const name = path.basename(relative);
  return (
    MODULE_ENTRIES.has(relative.split(path.sep, 1)[0]!) &&
    name !== "testdata" &&
    !name.endsWith("_test.go")
  );
}

const MODULE_ENTRIES: ReadonlySet<string> = new Set([
  "go.mod",
  "go.sum",
  "cmd",
  "driver",
  "internal",
  "utility",
]);

const TTSC_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
