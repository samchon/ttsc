package evidence

import "testing"

/**
 * Verifies the package entry comes from the `types` condition, not from `main`.
 *
 * `main` names the JavaScript a consumer runs; a citation addresses
 * declarations. Following `main` would resolve to a file with no declaration of
 * `get`, and the citation would be reported as unresolved.
 *
 *  1. Point `main` at a JavaScript file and `types` at the declarations.
 *  2. Select the package and acknowledge what its declarations expose.
 *  3. Assert silence, and that the declared function is owed without the
 *     citation, which is only reachable through the `types` condition.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule runs the graph rule with a function claim over src/views/** and the `@org/api` package reference (main pointing at lib/index.js, types condition at lib/index.d.ts), where a view cites `{@link api.get}`; assertSatisfied requires an empty list, and the function `get` to be owed once the citation is taken away.
 * @evidence contracts/testing.md#independent-expectations The expectation is authored from the entry-resolution contract: `main` names the JavaScript a consumer runs while a citation addresses declarations, so the `types` condition supplies the entry; following `main` would resolve to a file with no declarations.
 * @evidence contracts/testing.md#distinguishing-cases Both a JavaScript file and a declaration file exist for `get`. Silence requires `get` to be found in the declarations, because a population read from `main` holds no `get` and leaves the citation unresolved.
 * @evidence contracts/testing.md#execution-ownership TestGraphReadsThePackageEntryFromItsTypesCondition is a Go unit entry in the native test process; runIndexRule holds the fixtures (including a node_modules package) in memory and calls the graph rule directly, with no consumer install or product host.
 */
func TestGraphReadsThePackageEntryFromItsTypesCondition(t *testing.T) {
  assertSatisfied(t, runIndexRule, map[string]string{
    "node_modules/@org/api/package.json":   packageManifest,
    "node_modules/@org/api/lib/index.js":   "export function get() {}\n",
    "node_modules/@org/api/lib/index.d.ts": "export declare function get(): void;\n",
    "src/views/detail.ts": `
import type * as api from "@org/api";

/** @evidence {@link api.get} Renders this operation's response. */
export function detail(): void {}
`,
  }, `{"claims":[{
    "type":"typescript",
    "files":["src/views/**"],
    "symbol":"function",
    "reference":{"type":"typescript","package":"@org/api","symbol":"function"}
  }]}`, owedUnit{"TypeScript function", "get"})
}
