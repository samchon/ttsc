package graph

import "testing"

// TestAssignedImplementationsKeepTheirEvidenceFile verifies every use inside an
// assigned function names the file of the assignment, also after another
// assignment to the same declaration inside it.
//
// The span of a use is read against its file. Without the file it would be read
// against the one that declares the member.
//
//  1. Assign to a member in another file than its declaration, and assign to it
//     again two functions deeper.
//  2. Require both calls of the member with the assigning file.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over two authored files, and the file of each call edge is read.
// @evidence contracts/testing.md#independent-expectations Both calls are written in main.ts, while types.ts declares the member.
// @evidence contracts/testing.md#distinguishing-cases The inner assignment ends before the call to outer. A state that is dropped instead of restored there loses that file alone.
// @evidence contracts/testing.md#execution-ownership The Program is loaded and closed in this process, in the test's temporary directory.
func TestAssignedImplementationsKeepTheirEvidenceFile(t *testing.T) {
  fixture := buildSources(t, map[string]string{
    "types.ts": `export class First { static run: () => void; }
export class Second { static run: () => void; }
export function inner(): void {}
export function outer(): void {}
`,
    "main.ts": `import { First, Second, inner, outer } from "./types";
First.run = () => {
  Second.run = () => {
    First.run = () => { inner(); };
  };
  outer();
};
`,
  })
  from := fixture.id(t, "types.ts", "First.run", NodeVariable)
  want := string(sourceFile(t, fixture.prog, "main.ts").FileName())
  for _, name := range []string{"inner", "outer"} {
    edge := findEdge(fixture.graph, from, fixture.id(t, "types.ts", name, NodeFunction), EdgeValueCall)
    if edge == nil {
      t.Errorf("First.run does not call %s", name)
    } else if edge.File != want {
      t.Errorf("the call to %s is in %q, want %q", name, edge.File, want)
    }
  }
}
