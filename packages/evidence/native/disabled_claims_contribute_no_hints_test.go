package evidence

import (
  "testing"
)

/**
 * Verifies disabled references add no citation hint beside one enabled Markdown target.
 *
 * A hint of a staged reference would offer a target that no enabled claim owes.
 *
 * 1. Configure disabled Markdown and TypeScript references.
 * 2. Satisfy one enabled Markdown reference.
 * 3. Require the citation and the exclusion list to hold only docs/live.md#live.
 *
 * @evidence contracts/testing.md#behavioral-verification runGraphHints returns a silent graph and exactly one insert, docs/live.md#live, for the citation trigger and for the exclusion trigger, despite configured staged Markdown and TypeScript references.
 * @evidence contracts/testing.md#independent-expectations A disabled claim contributes no active reference population. The authored live target and exact singleton citation list establish the expected result independently of staged selections.
 * @evidence contracts/testing.md#distinguishing-cases A disabled claim contains a strict Markdown reference and a TypeScript reference that admits exclusions beside one satisfied enabled Markdown claim. Each trigger filters the references on its own, so both lists are read.
 * @evidence contracts/testing.md#execution-ownership TestDisabledClaimsContributeNoHints is the Go unit entry discovered beside the native package. Its runGraphHints fixture executes Check and the simulated passing gate before Hints in the same process; it does not launch an editor, LSP host or native artifact.
 */
func TestDisabledClaimsContributeNoHints(t *testing.T) {
  hints, messages := runGraphHints(t, map[string]string{
    "docs/live.md":   "## Live Requirement {#live}\n",
    "docs/staged.md": "## Staged Requirement {#staged}\n",
    "src/live.ts": `/** @evidence docs/live.md#live Live implementation. */
export interface ILive {}
`,
    "src/staged.ts":    "export interface IStaged {}\n",
    "src/reference.ts": "export interface IReference {}\n",
  }, `{"claims":[
    {
      "type":"typescript",
      "disabled":true,
      "files":["src/staged.ts"],
      "symbol":"type",
      "reference":[
        {
          "type":"markdown",
          "files":["docs/staged.md"],
          "symbol":"h2",
          "noEvidenceExclude":true,
          "uniqueEvidence":true,
          "singleEvidencePerSymbol":true
        },
        {
          "type":"typescript",
          "files":["src/reference.ts"],
          "symbol":"type"
        }
      ]
    },
    {
      "type":"typescript",
      "files":["src/live.ts"],
      "symbol":"type",
      "reference":{"type":"markdown","files":["docs/live.md"],"symbol":"h2"}
    }
  ]}`)
  assertNoProblems(t, messages)
  for _, tag := range []string{"@evidence ", "@evidenceExclude "} {
    offered := targetInserts(targetHintsAt(hints, tag))
    if len(offered) != 1 || offered[0] != "docs/live.md#live" {
      t.Errorf("a disabled claim leaked into the hints of %q: %v", tag, offered)
    }
  }
}
