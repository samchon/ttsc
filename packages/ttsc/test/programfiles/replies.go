// Package programfiles checks the file lists all resident hosts send.
package programfiles

import (
  "encoding/json"
  "testing"
)

// CheckReplies checks the two fields that decide whether the launcher keeps,
// reuses or clears the previous file list. Decoding into a slice would lose
// the difference between an absent field and a JSON null.
func CheckReplies[T any](t *testing.T, failed, reused, empty T) {
  t.Helper()
  check := func(reply T, files, unchanged string) {
    t.Helper()
    data, err := json.Marshal(reply)
    if err != nil {
      t.Fatal(err)
    }
    var fields map[string]json.RawMessage
    if err := json.Unmarshal(data, &fields); err != nil {
      t.Fatal(err)
    }
    if string(fields["programFiles"]) != files || string(fields["programFilesUnchanged"]) != unchanged {
      t.Errorf("want programFiles=%q and programFilesUnchanged=%q, got %s", files, unchanged, data)
    }
  }
  check(failed, "", "")
  check(reused, "", "true")
  check(empty, "[]", "")
}
