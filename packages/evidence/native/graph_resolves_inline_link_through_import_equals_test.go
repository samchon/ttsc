package evidence

import "testing"

/**
 * Verifies `import x = require("m")` resolves an inline link target.
 *
 * It names the module as a whole, as a namespace import does. An alias of an
 * entity name is written with the same keyword and names no module.
 *
 *  1. Import a module by require and cite one of its callables.
 *  2. Alias an entity name and cite through the alias.
 *  3. Assert silence for the first and an unresolved name for the second.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule evaluates the import-scope graph over a view that cites `{@link questions.get}`. The case reads the diagnostics.
 * @evidence contracts/testing.md#independent-expectations TypeScript binds the whole module to the name of an import by require, so `questions.get` is the exported `get` and nothing stays owed.
 * @evidence contracts/testing.md#distinguishing-cases The alias `questions = Local.api` uses the same declaration kind without a module, and its citation must stay unresolved.
 * @evidence contracts/testing.md#execution-ownership TestGraphResolvesInlineLinkThroughImportEquals is a Go unit entry in the native test process. runIndexRule holds the fixtures in memory and starts no process.
 */
func TestGraphResolvesInlineLinkThroughImportEquals(t *testing.T) {
  view := func(imported string) map[string]string {
    return map[string]string{
      "src/api/questions.ts": "export function get(): void {}\n",
      "src/views/detail.ts": imported + `

/** @evidence {@link questions.get} Renders this operation's response. */
export function detail(): void {}
`,
    }
  }
  assertNoProblems(t, runIndexRule(t, view(`import questions = require("./../api/questions.js");`), importScopeConfig))
  assertProblemContains(t, runIndexRule(t, view(`import questions = Local.api;`), importScopeConfig), "Unimported evidence target '{@link questions.get}'")
}
