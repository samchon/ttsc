package linthost

import (
  "os"
  "path/filepath"
  "testing"
  "time"
)

// TestReadSettledFileRefusesAFileThatChangesDuringTheRead verifies that a
// content is bound to its path only when nothing about the file moved.
//
//  1. Change the file while the read resolves its path for the first time, which
//     is after the first look at the file and before its content is read.
//  2. Require the content without a settled read, and a settled one for a file
//     that stays.
//
// @evidence contracts/testing.md#behavioral-verification The read of a JSON config and of a contributor runs on a real file, and only the moment of the edit is authored.
// @evidence contracts/testing.md#independent-expectations Every row changes one fact of the file between the two looks, so the two looks cannot agree.
// @evidence contracts/testing.md#distinguishing-cases Length, time, permission, a replaced and a removed file change one at a time beside a file that stays.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls on one temporary directory. A system that locks an open file or keeps no permission leaves out the row it cannot perform.
func TestReadSettledFileRefusesAFileThatChangesDuringTheRead(t *testing.T) {
  directory := t.TempDir()
  file, other := filepath.Join(directory, "file"), filepath.Join(directory, "other")
  physical := "/file"
  for _, row := range []struct {
    name    string
    change  func() error
    settled bool
  }{
    {name: "stays", change: func() error { return nil }, settled: true},
    {name: "grows", change: func() error { return os.WriteFile(file, []byte("longer text"), 0o644) }},
    {name: "is touched", change: func() error { return os.Chtimes(file, time.Time{}, time.Unix(1, 0)) }},
    {name: "loses a permission", change: func() error { return os.Chmod(file, 0o444) }},
    {name: "is replaced", change: func() error { return os.Rename(other, file) }},
    {name: "is removed", change: func() error { return os.Remove(file) }},
  } {
    // Each row starts with a new entry, whatever the row before it left.
    if err := os.Chmod(file, 0o644); err != nil && !os.IsNotExist(err) {
      t.Fatal(err)
    }
    writeFile(t, file, "text")
    writeFile(t, other, "text")
    looks := 0
    var failed error
    content, _, settled, err := readSettledFile(file, func(string) *string {
      if looks++; looks == 1 {
        failed = row.change()
      }
      return &physical
    })
    if failed != nil {
      t.Logf("a file that %s cannot be played here: %v", row.name, failed)
      continue
    }
    if err != nil || len(content) == 0 || looks != 2 || settled != row.settled {
      t.Errorf("a file that %s: settled = %t after %d looks with %q (%v), want %t", row.name, settled, looks, content, err, row.settled)
    }
  }
}
