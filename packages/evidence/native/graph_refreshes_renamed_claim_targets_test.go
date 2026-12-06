package evidence

import (
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// TestGraphRefreshesRenamedClaimTargets verifies that fresh graph checks replace
// the selected targets of edited Markdown and TypeScript inputs.
//
//  1. Check a fully acknowledged graph in one project root.
//  2. Change a Markdown anchor, then repair its citation.
//  3. Rename a namespace property and class method, then repair their citations.
//
// @evidence contracts/testing.md#behavioral-verification Each check reenters the real graph rule at the same project root with the currently authored Markdown and parsed source bytes. Failing checks report both the stale citation and the newly owed target; controls require a clean verdict.
// @evidence contracts/testing.md#independent-expectations Citation text and obligation identities are literal names chosen in the fixture. Both old and newly introduced names are tested explicitly.
// @evidence contracts/testing.md#distinguishing-cases Markdown-only and TypeScript-only target edits each fail independently and repair successfully. Stable checks around each edit ensure the failure does not come from an invalid baseline.
// @evidence contracts/testing.md#execution-ownership This untagged Go test is discovered by the native Evidence test package. It invokes the graph rule with no installed consumer, compiler subprocess or watched host. The compact boundary owns watched delivery and resident graph publication.
func TestGraphRefreshesRenamedClaimTargets(t *testing.T) {
  root := t.TempDir()
  files := map[string]string{
    "docs/spec.md": "## Alpha\n",
    "src/implementation.ts": `/** @evidence docs/spec.md#alpha Implements Alpha. */
export interface Implementation {}`,
    "src/contracts.ts": `export namespace Api { export const state = "ready"; }
export class Service { run(): void {} }`,
    "src/ledger.ts": `import type { Api, Service } from "./contracts.js";
/**
 * @evidence {@link Api.state} Documents state.
 * @evidence {@link Service.prototype.run} Documents the operation.
 */
export interface Ledger {}`,
  }
  const config = `{"claims":[
  {"type":"typescript","files":["src/implementation.ts"],"symbol":"type","reference":{"type":"markdown","files":["docs/spec.md"],"symbol":"h2"}},
  {"type":"typescript","files":["src/ledger.ts"],"symbol":"type","reference":{"type":"typescript","files":["src/contracts.ts"],"symbol":["function","property"]}}
]}`
  check := func() []string {
    t.Helper()
    return runIndexRuleAtSeverity(t, root, files, config, rule.SeverityError).messages
  }

  assertNoProblems(t, check())
  files["docs/spec.md"] = "## Beta\n"
  staleMarkdown := check()
  assertProblemContains(t, staleMarkdown, "Unresolved evidence target 'docs/spec.md#alpha'")
  assertProblemContains(t, staleMarkdown, "Missing acknowledgement for 'docs/spec.md#beta'")
  files["src/implementation.ts"] = strings.Replace(files["src/implementation.ts"], "#alpha", "#beta", 1)
  assertNoProblems(t, check())

  files["src/contracts.ts"] = `export namespace Api { export const status = "ready"; }
export class Service { execute(): void {} }`
  staleTypeScript := check()
  assertProblemContains(t, staleTypeScript, "Unreachable evidence target '{@link Api.state}'")
  assertProblemContains(t, staleTypeScript, "Missing acknowledgement for 'Service.prototype.execute'")
  files["src/ledger.ts"] = strings.NewReplacer("Api.state", "Api.status", "Service.prototype.run", "Service.prototype.execute").Replace(files["src/ledger.ts"])
  assertNoProblems(t, check())
}
