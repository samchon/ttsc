/**
 * Identify declaration inputs as TypeScript-Go does in tspath/extension.go.
 * Only the basename counts. An arbitrary extension after `.d.` works with `.ts`
 * alone, and all markers are case sensitive (#3549).
 *
 * @evidence contracts/common.md#principled-implementation The compiler's two module suffixes and its general .ts basename rule decide declaration status.
 * @evidence contracts/common.md#clear-and-simple-design Emit, workspace and import consumers share this predicate.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No source text, package metadata or case folding substitutes for the compiler's file name rule.
 * @evidence contracts/common.md#meaningful-documentation The summary identifies the upstream owner and the arbitrary extension exception.
 * @evidence contracts/portability.md#os-neutral-implementation Both compiler separators delimit the basename on every host. The path passed by the caller remains unchanged.
 * @evidence contracts/performance.md#efficient-algorithms Suffix checks precede a linear search for the last marker. Only a separator after that marker can put it in a parent directory.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work No filesystem reads or shared work occur.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only a numeric index is needed during the call.
 */
export function isDeclarationFile(file: string): boolean {
  if (file.endsWith(".d.mts") || file.endsWith(".d.cts")) return true;
  if (!file.endsWith(".ts")) return false;
  const marker = file.lastIndexOf(".d.");
  return (
    marker >= 0 && !file.includes("/", marker) && !file.includes("\\", marker)
  );
}
