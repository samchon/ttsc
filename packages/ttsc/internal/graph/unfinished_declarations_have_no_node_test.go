package graph

import "testing"

// TestUnfinishedDeclarationsHaveNoNode verifies a source in the middle of an
// edit yields the declarations that have a name and nothing for the others.
//
// The server builds the graph of every saved state. A node without a name would
// answer to no request, and a panic would end the session.
//
//  1. Write functions and an enum without a name, a class with an empty element
//     and a decorator without an expression.
//  2. Require the named declarations alone, and no decorator.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over a Program with syntax errors, and the complete list of its declarations is read.
// @evidence contracts/testing.md#independent-expectations The names are the identifiers the fixture writes.
// @evidence contracts/testing.md#distinguishing-cases Each unnamed declaration holds or stands beside a named one. The named one inside an unnamed function has no name of its own to answer to.
// @evidence contracts/testing.md#execution-ownership The Program is loaded and closed in this process, in the test's temporary directory.
func TestUnfinishedDeclarationsHaveNoNode(t *testing.T) {
  fixture := buildSources(t, map[string]string{
    "main.ts": `export function outer(): void {
  function () {}
}
function () {
  function inner(): void {}
}
@ export class Unfinished {
  ;
  run(): void {}
}
`,
    "enum.ts": "export const kept = 1;\nenum { First }\n",
  })
  requireList(t, "declarations", fixture.declarations(), []string{"Unfinished", "Unfinished.run", "kept", "outer"})
  if decorators := fixture.graph.Decorators; len(decorators) != 0 {
    t.Errorf("a decorator without an expression became %+v", *decorators[0])
  }
}
