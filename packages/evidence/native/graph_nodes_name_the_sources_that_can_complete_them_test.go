package evidence

import (
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies a published artifact set names the sources that can complete it.
 *
 * An inactive claim's references are not loaded, so a resident session holding
 * the set must learn which source gives that claim its first host.
 *
 *  1. Publish one active claim beside a claim whose file declares no function.
 *  2. Require the inactive claim's glob, also after the state is reused.
 *  3. Add the function and require its document and no pending input.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over an in-memory project, then GraphNodes and PendingGraphInputs project its state. The first graph publishes docs/type.md only and names src/api/**. ReuseProjectState keeps that answer. The second graph publishes both documents and names nothing.
 * @evidence contracts/testing.md#independent-expectations The claims, their globs and the declarations that activate them are authored, so the withheld document and the glob that brings it back are literals.
 * @evidence contracts/testing.md#distinguishing-cases The active claim's glob must not appear. A third claim is inactive in both graphs but references TypeScript alone, which publishes no artifact, so it must not appear either.
 * @evidence contracts/testing.md#execution-ownership TestGraphNodesNameTheSourcesThatCanCompleteThem runs the rule in the Go test process over files held in memory. It starts no Node process and no compiler host.
 */
func TestGraphNodesNameTheSourcesThatCanCompleteThem(t *testing.T) {
  const config = `{"claims":[
    {"type":"typescript","files":["src/model/**"],"symbol":"type",
     "reference":{"type":"markdown","files":["docs/type.md"],"symbol":"file"}},
    {"type":"typescript","files":["src/api/**"],"symbol":"function",
     "reference":{"type":"markdown","files":["docs/function.md"],"symbol":"file"}},
    {"type":"typescript","files":["src/view/**"],"symbol":"function",
     "reference":{"type":"typescript","files":["src/model/**"],"symbol":"type"}}
  ]}`
  files := map[string]string{
    "docs/type.md":     "# Type\n",
    "docs/function.md": "# Function\n",
    "src/model/a.ts":   "/** @evidence docs/type.md Declares the documented type. */\nexport interface A {}\n",
    "src/api/a.ts":     "export const a = 1;\n",
    "src/view/a.ts":    "export const view = 1;\n",
  }
  inactive, messages := runGraphContext(t, files, config)
  assertNoProblems(t, messages)
  if got := sortedAddresses(graphRule{}.GraphNodes(inactive)); !slices.Equal(got, []string{"docs/type.md"}) {
    t.Fatalf("only the active claim's document may be published, got %v", got)
  }
  want := []rule.ProjectInput{{Kind: rule.ProjectInputGlob, Pattern: "src/api/**"}}
  if got := (graphRule{}).PendingGraphInputs(inactive); !slices.Equal(got, want) {
    t.Fatalf("pending inputs = %v, want %v", got, want)
  }

  // The fixture has no physical path lookup, which alone forbids the reuse.
  inactive.State.(*graphCycleState).Dependencies.unknown = false
  reused, ok := graphRule{}.ReuseProjectState(inactive.State, rule.ProjectSourceChanges{})
  if !ok {
    t.Fatal("an unchanged Program must keep the graph")
  }
  if got := (graphRule{}).PendingGraphInputs(&rule.GraphContext{State: reused}); !slices.Equal(got, want) {
    t.Fatalf("a reused state must keep its pending inputs, got %v", got)
  }

  files["src/api/a.ts"] = "/** @evidence docs/function.md Implements the documented function. */\nexport function a(): void {}\n"
  complete, messages := runGraphContext(t, files, config)
  assertNoProblems(t, messages)
  if got := sortedAddresses(graphRule{}.GraphNodes(complete)); !slices.Equal(got, []string{"docs/function.md", "docs/type.md"}) {
    t.Fatalf("both documents must be published, got %v", got)
  }
  if got := (graphRule{}).PendingGraphInputs(complete); len(got) != 0 {
    t.Fatalf("a complete set must name no source, got %v", got)
  }
}
