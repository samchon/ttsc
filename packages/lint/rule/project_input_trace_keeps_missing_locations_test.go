package rule

import (
  "os"
  "path/filepath"
  "runtime"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestProjectInputTraceKeepsMissingLocations verifies that a negative read and
// a later deletion still depend on the location behind a link (#3211).
//
//  1. Record absence and build the index while only a sibling is reported.
//  2. Create the target and require the old read to change.
//  3. Record presence and remove the target before the first lookup.
//
// @evidence contracts/testing.md#behavioral-verification The trace must select the changed name before replay can detect the new answer.
// @evidence contracts/testing.md#independent-expectations An absent file has no realpath proof. Its creation and deletion both change a read through the link.
// @evidence contracts/testing.md#distinguishing-cases Indexing only existing targets loses both transitions. Selecting the entire target directory also selects the sibling.
// @evidence contracts/testing.md#execution-ownership Each subtest owns its directory. A Windows junction exercises directory traversal without file link privileges.
func TestProjectInputTraceKeepsMissingLocations(t *testing.T) {
  check := func(t *testing.T, fileLink bool) {
    root := t.TempDir()
    folder := filepath.Join(root, "target")
    if err := os.Mkdir(folder, 0o755); err != nil {
      t.Fatal(err)
    }
    target := filepath.Join(folder, "input.ts")
    sibling := filepath.Join(folder, "other.ts")
    entry := filepath.Join(root, "alias")
    linked := filepath.Join(entry, "input.ts")
    var err error
    switch {
    case fileLink:
      linked = entry
      err = os.Symlink(filepath.Join("target", "input.ts"), entry)
    case runtime.GOOS == "windows":
      err = windowsjunction.Create(entry, folder)
    default:
      err = os.Symlink(folder, entry)
    }
    if err != nil {
      t.Fatal(err)
    }
    absent := NewProjectInputTrace(nil)
    if _, err := absent.ReadFile(linked); !os.IsNotExist(err) {
      t.Fatalf("missing read returned %v", err)
    }
    if configevaluations.PhysicalPath(linked) != nil || absent.Touches(sibling) {
      t.Fatal("absence acquired a realpath or selected an unrelated sibling")
    }
    direct := NewProjectInputTrace(nil)
    if _, err := direct.ReadFile(target); !os.IsNotExist(err) {
      t.Fatalf("missing direct read returned %v", err)
    }
    if !direct.Touches(linked) {
      t.Error("missed the missing target reported through a link")
    }
    if err := os.WriteFile(target, []byte("source"), 0o644); err != nil {
      t.Fatal(err)
    }
    if !absent.Touches(target) || absent.Stands(nil) {
      t.Error("missed creation after indexing absence")
    }

    present := NewProjectInputTrace(nil)
    if _, err := present.ReadFile(linked); err != nil {
      t.Fatal(err)
    }
    if err := os.Remove(target); err != nil {
      t.Fatal(err)
    }
    if !present.Touches(target) || present.Stands(nil) {
      t.Error("missed deletion before the first lookup")
    }
    if present.Touches(sibling) {
      t.Error("selected an unrelated sibling after deletion")
    }
  }
  t.Run("directory", func(t *testing.T) { check(t, false) })
  if runtime.GOOS != "windows" {
    t.Run("file", func(t *testing.T) { check(t, true) })
  }
}
