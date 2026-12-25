package driver

import (
  "fmt"
  "testing"
)

// TestSessionKeepsOneRecordPerOverlayKey verifies that a resident edit owns
// one cleanup record per buffer across path spellings (samchon/ttsc#3107).
//
//  1. Submit 128 spellings and texts for one file in a batch.
//  2. Check the last text and the number of buffers and ownership records.
//  3. Reconstruct the program with a new import and keep an unrelated buffer.
//
// @evidence contracts/testing.md#behavioral-verification ApplyAll installs the batch. Apply changes the graph. Both the parsed source and the resident overlay are inspected.
// @evidence contracts/testing.md#independent-expectations All redundant components cancel. The final submitted value is 127. Only one member belongs to the session's edits.
// @evidence contracts/testing.md#distinguishing-cases A session edit survives a reconstruction while an unrelated caller override remains outside session ownership.
// @evidence contracts/testing.md#execution-ownership One memory project owns the session and its overlay. No process starts.
func TestSessionKeepsOneRecordPerOverlayKey(t *testing.T) {
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  write("src/kept.ts", "export const kept = 0;\n")
  edited := write("src/edited.ts", "export const edited = 0;\n")
  session := newIncrementalSession(t, root)
  defer session.Close()
  edits := make([]SessionEdit, 128)
  for i := range edits {
    edits[i] = SessionEdit{
      Path:    fmt.Sprintf("%s/src/sub%d/../edited.ts", root, i),
      Content: fmt.Sprintf("export const edited = %d;\n", i),
    }
  }
  session.ApplyAll(edits)
  check := func(want string, buffers int) {
    t.Helper()
    file := session.sourceFile(edited)
    if file == nil || file.Text() != want {
      t.Fatal("the program lost the last edit")
    }
    if len(session.overlay.overrides) != buffers || len(session.overridden) != 1 {
      t.Errorf("one member retained %d cleanup records and %d buffers", len(session.overridden), len(session.overlay.overrides))
    }
  }
  check("export const edited = 127;\n", 1)
  unrelated := root + "/outside.ts"
  session.overlay.Set(unrelated, "untouched")
  const moved = "import \"./kept\";\nexport const edited = 128;\n"
  if session.Apply(edited, moved) {
    t.Fatal("adding an import did not reconstruct the program")
  }
  check(moved, 2)
  if text, ok := session.overlay.Get(unrelated); !ok || text != "untouched" {
    t.Error("reconstruction removed another owner's buffer")
  }
}
