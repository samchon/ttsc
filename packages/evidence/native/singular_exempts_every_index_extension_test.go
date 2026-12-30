package evidence

import (
  "testing"
)

/**
 * Verifies the index exemption is keyed on the base name, not the extension.
 *
 * A project's entry point is `index.ts`, `index.tsx`, `index.mts`, or
 * `index.cts` depending on its module setup, and an exemption that matched only
 * one of them would report the others for a name no identifier can have.
 *
 *  1. Declare one differently named identity in each index extension.
 *  2. Run the rule.
 *  3. Assert every extension is exempt from the name match.
 *  4. Declare it in a `main` file of each extension, and assert each is reported.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule reports nothing for an index file of any of the four extensions, and exactly one finding for a main file of each, which names that file and evidence.
 * @evidence contracts/testing.md#independent-expectations A project's entry point is `index.ts`, `index.tsx`, `index.mts`, or `index.cts` depending on its module setup, and an exemption that matched only one of them would report the others for a name no identifier can have. The authored scenario requires this outcome: Assert every extension is exempt from the name match.
 * @evidence contracts/testing.md#distinguishing-cases Each index file has a main file of its extension beside it, which differs by the base name alone. A rule that exempts an extension, or never reads its files, fails on the main file.
 * @evidence contracts/testing.md#execution-ownership TestSingularExemptsEveryIndexExtension runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularExemptsEveryIndexExtension(t *testing.T) {
  source := `
export const evidence = { name: "evidence" };
`
  for _, path := range []string{
    "src/index.ts",
    "src/index.tsx",
    "src/index.mts",
    "src/index.cts",
  } {
    assertNoProblems(t, runSingularRule(t, path, source))
  }
  for _, name := range []string{"main.ts", "main.tsx", "main.mts", "main.cts"} {
    assertReported(t, runSingularRule(t, "src/"+name, source), "A file takes the name of its public identity, but '"+name+"' declares 'evidence'.")
  }
}
