package driver

import (
  "fmt"
  "runtime"
  "testing"
  "weak"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// TestSessionKeepsOneGenerationThroughManyEdits verifies what a resident Session
// holds does not grow with the number of its edits.
//
// A host lives as long as its watch. Anything an edit adds and no later one
// removes, such as a link from a generation to the one before, ends in the
// host's death after a day of work.
//
//  1. Edit one file forty times and answer after each edit. Every eighth edit
//     moves an import, so it builds a Program.
//  2. Collect: only the last compiler Program is left.
//  3. Require one override, for the one file that was edited.
//
// @evidence contracts/testing.md#behavioral-verification A real Session applies each edit and answers through the production diagnostic path.
// @evidence contracts/testing.md#independent-expectations Reachability is the collector's own answer, and one edited file has one text.
// @evidence contracts/testing.md#distinguishing-cases Updates in place stand beside constructions, whose Programs borrow files from the one before.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a project in memory; it starts no process.
func TestSessionKeepsOneGenerationThroughManyEdits(t *testing.T) {
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  write("src/kept.ts", "export const kept: number = \"kept\";\n")
  edited := write("src/edited.ts", "export const edited = 0;\n")
  session := newIncrementalSession(t, root)
  defer session.Close()

  generations := []weak.Pointer[shimcompiler.Program]{weak.Make(session.Program().TSProgram)}
  for index := 1; index <= 40; index++ {
    text := fmt.Sprintf("export const edited = %d;\n", index)
    // The import comes with one edit of eight and leaves with the next.
    if index%8 == 0 {
      text = "import \"./kept\";\n" + text
    }
    session.Apply(edited, text)
    if found := session.Program().Diagnostics(); len(found) != 1 {
      t.Fatalf("edit %d: %d diagnostics, want the one of the kept file", index, len(found))
    }
    generations = append(generations, weak.Make(session.Program().TSProgram))
  }
  runtime.GC()
  live := 0
  for _, generation := range generations {
    if generation.Value() != nil {
      live++
    }
  }
  if live != 1 {
    t.Errorf("%d of %d generations are held, want the last one", live, len(generations))
  }
  if overrides := len(session.overlay.overrides); overrides != 1 || len(session.overridden) != 1 {
    t.Errorf("one edited file has %d texts and %d records", overrides, len(session.overridden))
  }
}
