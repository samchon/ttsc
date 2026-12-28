package graph

import (
  "encoding/json"
  "testing"
)

// TestDecoratorsReachTheDumpWithTheirLiterals verifies the dump carries each
// decorator as written, with the arguments whose value the syntax fixes.
//
//  1. Decorate a class without a call and with a string, both booleans and a
//     value only the program knows.
//  2. Require both decorators in their order on the node of the class.
//
// @evidence contracts/testing.md#behavioral-verification Build and NewDumpFacts run over one authored Program, and the decorators of the node are compared as JSON.
// @evidence contracts/testing.md#independent-expectations Names, order and literals are written in the fixture.
// @evidence contracts/testing.md#distinguishing-cases false is a literal and must not be dropped like the dynamic value beside it. A decorator without a call has an empty list, not null.
// @evidence contracts/testing.md#execution-ownership The Program is loaded and closed in this process, in the test's temporary directory.
func TestDecoratorsReachTheDumpWithTheirLiterals(t *testing.T) {
  fixture := buildSources(t, map[string]string{"main.ts": "function Flag(...values: unknown[]): any { void values; return () => {}; }\n" +
    "const Plain: any = () => {};\n" +
    "const dynamic = 1 + 1;\n" +
    "@Plain\n" +
    "@Flag(true, dynamic, false, `text`)\n" +
    "export class Marked {}\n"})
  facts, err := NewDumpFacts(fixture.graph, NewWirePaths(t.TempDir()), nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  for _, node := range facts.Nodes {
    if node.Name != "Marked" {
      continue
    }
    got, err := json.Marshal(node.Decorators)
    if err != nil {
      t.Fatal(err)
    }
    if want := `[{"name":"Plain","arguments":[]},{"name":"Flag","arguments":[{"literal":true},{"literal":false},{"literal":"text"}]}]`; string(got) != want {
      t.Errorf("decorators:\n got %s\nwant %s", got, want)
    }
    return
  }
  t.Error("the dump has no node Marked")
}
