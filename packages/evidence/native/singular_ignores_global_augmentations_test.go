package evidence

import (
  "testing"
)

/**
 * Verifies an ambient global augmentation is not an identity.
 *
 * `declare global` is a module declaration whose name is the identifier
 * `global`, so a rule reading the name alone would demand the file be called
 * `global.ts`.
 *
 *  1. Augment the global scope and declare nothing else public.
 *  2. Run the rule against an unrelated file name.
 *  3. Assert silence.
 *  4. Put the same body in an exported namespace, and assert it is demanded.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule reports nothing for a `declare global` block, and exactly one finding, which names ambient.ts and Globals, once the block is the exported namespace Globals.
 * @evidence contracts/testing.md#independent-expectations `declare global` is a module declaration whose name is the identifier `global`, so a rule reading the name alone would demand the file be called `global.ts`. The authored scenario requires this outcome: Assert silence.
 * @evidence contracts/testing.md#distinguishing-cases The two sources differ by the head of one module declaration. A rule that counts every module declaration fails the first, and a rule that counts none fails the second.
 * @evidence contracts/testing.md#execution-ownership TestSingularIgnoresGlobalAugmentations runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularIgnoresGlobalAugmentations(t *testing.T) {
  assertNoProblems(t, runSingularRule(t, "src/ambient.ts", `
declare global {
  interface Window {
    evidence: string;
  }
}
export {};
`))
  assertReported(t, runSingularRule(t, "src/ambient.ts", `
export namespace Globals {
  interface Window {
    evidence: string;
  }
}
export {};
`), "A file takes the name of its public identity, but 'ambient.ts' declares 'Globals'.")
}
