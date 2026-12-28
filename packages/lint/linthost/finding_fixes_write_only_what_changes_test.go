package linthost

import (
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestFindingFixesWriteOnlyWhatChanges verifies which findings of a pass write
// their file, and which files the next pass reads again.
//
// A cascade ends when a pass names no file. A finding that leaves its text as it
// is must name none, or the cascade would run to its limit. A file that someone
// else saved is named although nothing was written, because the findings belong
// to a text that is gone.
//
//  1. Parse one source and put a text, or nothing, at its place on disk.
//  2. Apply one finding, and read the number of edits, the named files and the
//     text on disk.
//
// @evidence contracts/testing.md#behavioral-verification The function that ends every pass of fix and format writes a real file, and its three results and the file are compared.
// @evidence contracts/testing.md#independent-expectations Each edit and each text left on disk is written out here.
// @evidence contracts/testing.md#distinguishing-cases A finding without an edit, one that restates the text and one outside of it name no file. An applied edit and an outside save both name it, and only the first writes. A file that is gone is an error.
// @evidence contracts/testing.md#execution-ownership The function reads and writes by contract, so one file stands in a folder the test removes.
func TestFindingFixesWriteOnlyWhatChanges(t *testing.T) {
  runBesideOthers(t)
  const source = "let a = 1;\n"
  for _, row := range []struct {
    name       string
    edits      []TextEdit
    disk, left string
    applied    int
    named      bool
    failure    string
  }{
    {name: "no edit", disk: source, left: source},
    {name: "the text it has", edits: []TextEdit{{4, 5, "a"}}, disk: source, left: source},
    {name: "an edit behind the text", edits: []TextEdit{{90, 91, "b"}}, disk: source, left: source},
    {name: "another text", edits: []TextEdit{{4, 5, "b"}}, disk: source, left: "let b = 1;\n", applied: 1, named: true},
    {name: "a file saved since", edits: []TextEdit{{4, 5, "b"}}, disk: "let c = 1;\n", left: "let c = 1;\n", named: true},
    {name: "a file that is gone", edits: []TextEdit{{4, 5, "b"}}, failure: "@ttsc/lint fix: read "},
  } {
    file := filepath.Join(t.TempDir(), "main.ts")
    if row.disk != "" {
      writeFile(t, file, row.disk)
    }
    var want []string
    if row.named {
      want = []string{file}
    }
    applied, named, err := applyFindingFixesTracked([]*Finding{{File: parseSourceText(t, file, source), Fix: row.edits}})
    if (err != nil) != (row.failure != "") || err != nil && !strings.HasPrefix(err.Error(), row.failure) {
      t.Errorf("%s: error %v, want %q", row.name, err, row.failure)
    }
    if applied != row.applied || !slices.Equal(named, want) {
      t.Errorf("%s: %d edits in %q, want %d in %q", row.name, applied, named, row.applied, want)
    }
    if row.disk != "" {
      assertFileText(t, file, row.left)
    } else if _, err := os.Lstat(file); !os.IsNotExist(err) {
      t.Errorf("%s: a file was made: %v", row.name, err)
    }
  }
}
