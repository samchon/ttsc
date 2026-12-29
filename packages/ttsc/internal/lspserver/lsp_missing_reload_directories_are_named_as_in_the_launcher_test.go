package lspserver

import (
  "encoding/json"
  "os"
  "path/filepath"
  "runtime"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// TestLSPMissingReloadDirectoriesAreNamedAsInTheLauncher verifies the name that
// the digest of a missing reload directory holds (samchon/ttsc#3851).
//
// The launcher computes the digest of the session's start and the host compares
// its own with it. The host lowered every letter and the launcher only A to Z,
// so a missing directory with another capital looked changed from the start.
//
//  1. Fold each name of the table that the launcher's unit reads too.
//  2. Take the path of a missing directory with that name, and require the folded
//     name exactly where the launcher folds: on Windows, in a parent that ignores
//     the letter case.
//
// @evidence contracts/testing.md#behavioral-verification The fold and the path that the digest frames answer for each name.
// @evidence contracts/testing.md#independent-expectations The table holds both spellings as literals. test_filesystem_identity_within_matches_roots_and_slash_normalized_rootdirs requires them of the launcher.
// @evidence contracts/testing.md#distinguishing-cases ASCII capitals, a name without any, and capitals outside ASCII beside an ASCII one stand in the table.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over an empty temporary directory. The fold runs on every system, and the path takes the rule of the running one.
func TestLSPMissingReloadDirectoriesAreNamedAsInTheLauncher(t *testing.T) {
  data, err := os.ReadFile("../../test/fixtures/unit/missing-directory-names.json")
  if err != nil {
    t.Fatal(err)
  }
  var rows []struct{ Name, Folded string }
  if err := json.Unmarshal(data, &rows); err != nil || len(rows) == 0 {
    t.Fatalf("table of names: %v", err)
  }
  parent := pathidentity.Real(t.TempDir())
  folds := runtime.GOOS == "windows" && pathidentity.CaseIn(parent) == pathidentity.CaseIgnored
  for _, row := range rows {
    if got := foldMissingDirectoryName(row.Name); got != row.Folded {
      t.Errorf("%s: %s, want %s", row.Name, got, row.Folded)
    }
    want := row.Name
    if folds {
      want = row.Folded
    }
    want = filepath.ToSlash(parent) + "/" + want
    if got := projectInputPhysicalPathKey(filepath.Join(parent, row.Name)); got != want {
      t.Errorf("a missing directory: %s, want %s", got, want)
    }
  }
}
