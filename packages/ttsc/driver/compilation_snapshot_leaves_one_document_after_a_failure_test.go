package driver

import (
  "os"
  "path/filepath"
  "testing"
)

// TestCompilationSnapshotLeavesOneDocumentAfterAFailure verifies what a stage
// leaves in the invocation's folder when it cannot publish its answers.
//
// The document holds the source text of the project. A failed publication left
// it beside the place as `inputs.json.next` (samchon/ttsc#3860).
//
//  1. Save a view whose document is a folder, and require an error, that folder
//     alone and a view that is still to be written.
//  2. Free the place and save again, and require one written document.
//
// @evidence contracts/testing.md#behavioral-verification The production view saves into a real folder, which is listed after each save.
// @evidence contracts/testing.md#independent-expectations No system renames a file over a folder that holds an entry. The folder is listed by its names.
// @evidence contracts/testing.md#distinguishing-cases The same view fails at a blocked place and succeeds at a free one.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary folder; it starts no process.
func TestCompilationSnapshotLeavesOneDocumentAfterAFailure(t *testing.T) {
  folder := t.TempDir()
  document := filepath.Join(folder, "inputs.json")
  if err := os.MkdirAll(filepath.Join(document, "child"), 0o700); err != nil {
    t.Fatal(err)
  }
  view := emptySnapshot(newLinkedDisk("/project"), "stage")
  view.path, view.dirty = document, true
  for _, blocked := range []bool{true, false} {
    if !blocked {
      if err := os.RemoveAll(document); err != nil {
        t.Fatal(err)
      }
    }
    if err := view.save(); (err != nil) != blocked || view.dirty != blocked {
      t.Errorf("blocked %t: %v, still to be written %t", blocked, err, view.dirty)
    }
    entries, err := os.ReadDir(folder)
    if err != nil {
      t.Fatal(err)
    }
    if len(entries) != 1 || entries[0].Name() != "inputs.json" || entries[0].IsDir() != blocked {
      t.Errorf("blocked %t: the folder holds %v", blocked, entries)
    }
  }
  if view.writes != 1 {
    t.Errorf("one document was written, and %d were counted", view.writes)
  }
}
