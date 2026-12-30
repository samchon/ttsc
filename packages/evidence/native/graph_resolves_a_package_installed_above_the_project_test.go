package evidence

import "testing"

/**
 * Verifies a nested Program resolves a package installed above it.
 *
 * `packages/backend/test` is its own ttsc project, but the package manager
 * installed into `packages/backend/node_modules` one level up. Looking only
 * beside the project root leaves that Program unable to read the manifest of a
 * package it imports, and a reference with no resolved entry addresses its
 * units through the module that matched instead of the specifier a citation can
 * spell.
 *
 *  1. Install the package one directory above the project root.
 *  2. Select it from the nested project.
 *  3. Assert the obligation carries the address the entry gives it.
 *  4. Repeat with an unreadable manifest beside the project.
 *
 * @evidence contracts/testing.md#behavioral-verification The test installs `@org/api` (exports `./src/index.ts`, re-exporting `health`) in a node_modules directory one level above the project directory, and runRootedGraph runs the graph rule from that project with a function claim over features/** and a package reference over `src/**`; assertProblemContains requires `Missing acknowledgement for 'health.get'`.
 * @evidence contracts/testing.md#independent-expectations The expected address is authored from the package-entry contract: the package manager installed one level up, so the manifest must be found there and units addressed through the specifier a citation can spell (`health.get`), not through the matched module.
 * @evidence contracts/testing.md#distinguishing-cases A package reachable only from the parent of the project root; a resolver that looked beside the project only would find no manifest and address the unit by its module path instead. A nearer manifest that is no JSON installs nothing, so the search goes on.
 * @evidence contracts/testing.md#execution-ownership TestGraphResolvesAPackageInstalledAboveTheProject is a Go unit entry in the native test process; it calls the graph rule through runRootedGraph over files in memory below a nested project root, with no consumer install or product host.
 */
func TestGraphResolvesAPackageInstalledAboveTheProject(t *testing.T) {
  files := map[string]string{
    "node_modules/@org/api/package.json": `{
  "name": "@org/api",
  "exports": { ".": "./src/index.ts" }
}`,
    "node_modules/@org/api/src/index.ts":  "export * as health from \"./health\";\n",
    "node_modules/@org/api/src/health.ts": "export function get(): void {}\n",
    "project/features/detail.ts":          "export function detail(): void {}\n",
  }
  config := `{"claims":[{
    "type":"typescript",
    "files":["features/**"],
    "symbol":"function",
    "reference":{"type":"typescript","package":"@org/api","files":["src/**"],"symbol":"function"}
  }]}`
  assertProblemContains(t, runRootedGraph(t, files, config), "Missing acknowledgement for 'health.get'")

  files["project/node_modules/@org/api/package.json"] = "{"
  assertProblemContains(t, runRootedGraph(t, files, config), "Missing acknowledgement for 'health.get'")
}
