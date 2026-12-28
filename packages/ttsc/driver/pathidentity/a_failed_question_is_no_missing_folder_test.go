package pathidentity

import (
  "os"
  "path/filepath"
  "runtime"
  "testing"
)

// TestAFailedQuestionIsNoMissingFolder verifies what the running system answers
// for a folder that is missing and for one that it does not tell about.
//
// The parent answers for a missing folder. On macOS every error passed for a
// missing one, so a folder without permission took the answer of its parent and
// two of its names could become one input (samchon/ttsc#3836).
//
//  1. Ask for an existing folder and compare it with a lookup of a file under
//     another letter case.
//  2. Ask below a missing folder, below a file and for a pattern: all are missing.
//  3. Ask with a name that no system takes and, on macOS, in a folder without
//     permission: both stay unknown.
//
// @evidence contracts/testing.md#behavioral-verification CaseIn asks the running system about real folders.
// @evidence contracts/testing.md#independent-expectations The lookup of the file decides for the existing folder. The states of the others are made by the test.
// @evidence contracts/testing.md#distinguishing-cases A missing folder, a file in the place of one, a pattern, an impossible name and a closed folder each fail for another reason.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over a temporary folder. A system without the question answers CaseTold for all, and the superuser can open every folder, so that row is left out for it.
func TestAFailedQuestionIsNoMissingFolder(t *testing.T) {
  folder := t.TempDir()
  file := filepath.Join(folder, "File")
  if err := os.WriteFile(file, nil, 0o600); err != nil {
    t.Fatal(err)
  }
  existing := CaseTold
  if _, err := os.Stat(filepath.Join(folder, "fILE")); err == nil {
    existing = CaseIgnored
  }
  rows := map[string]LetterCase{
    folder:                                     existing,
    filepath.Join(folder, "missing"):           CaseMissing,
    filepath.Join(folder, "missing", "folder"): CaseMissing,
    filepath.Join(file, "folder"):              CaseMissing,
    filepath.Join(folder, "**"):                CaseMissing,
    filepath.Join(folder, "a\x00b"):            CaseUnknown,
  }
  if runtime.GOOS == "darwin" && os.Geteuid() != 0 {
    closed := filepath.Join(folder, "closed")
    if err := os.Mkdir(closed, 0); err != nil {
      t.Fatal(err)
    }
    rows[filepath.Join(closed, "folder")] = CaseUnknown
  }
  for path, want := range rows {
    if folderCase == nil {
      want = CaseTold
    }
    if got := CaseIn(path); got != want {
      t.Errorf("%q: %d, want %d", path, got, want)
    }
  }
}
