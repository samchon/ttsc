package main

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestBaselineThatCannotBeReadKeepsItsReasons verifies writing the baseline does
// not replace a file it could not read.
//
// The file holds the reasons of the producer exemptions, which a maintainer
// wrote and no command can compute again (#3808).
//
//  1. Leave a baseline with a reason writable and not readable.
//  2. Write the baseline.
//  3. Require the reason in the file. A user or system that reads it all the same
//     must have carried the reason over.
//
// @evidence contracts/testing.md#behavioral-verification Runs the baseline writer over a real file and reads what is left.
// @evidence contracts/testing.md#independent-expectations The reason is authored in the case.
// @evidence contracts/testing.md#distinguishing-cases The file refuses the read and allows the write, which is the only state where taking it as absent destroys it.
// @evidence contracts/testing.md#execution-ownership The Go unit writes one file in its own temporary folder.
func TestBaselineThatCannotBeReadKeepsItsReasons(t *testing.T) {
  const reason = "The caller owns its token."
  baseline := filepath.Join(t.TempDir(), "baseline.json")
  if err := os.WriteFile(baseline, []byte(`{ "accepted": [], "producer_exemptions": { "core.Token": "`+reason+`" } }`), 0o600); err != nil {
    t.Fatal(err)
  }
  if err := os.Chmod(baseline, 0o200); err != nil {
    t.Fatal(err)
  }
  runWriteBaseline([]finding{{"FUNC", "core", "Count", ""}}, baseline)
  if err := os.Chmod(baseline, 0o600); err != nil {
    t.Fatal(err)
  }
  if text, err := os.ReadFile(baseline); err != nil || !strings.Contains(string(text), reason) {
    t.Errorf("the baseline lost its reason (%v):\n%s", err, text)
  }
}
