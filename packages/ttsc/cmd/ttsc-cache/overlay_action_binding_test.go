package main

import (
  "strings"
  "testing"
)

// TestOverlayActionBinding verifies that moving an index or substituting
// another valid output cannot change an action's answer (#3241).
//
//  1. Publish two different equal-length bodies and reopen the store.
//  2. Copy one action over the other, then change the output ID or size.
//  3. Read an older mapping and replace it with a legitimate shared output.
//
// @evidence contracts/testing.md#behavioral-verification A live lookup and the sealer's mapping reader inspect the same edited records.
// @evidence contracts/testing.md#independent-expectations Distinct literal inputs have distinct digests. Only a new put assigns the same output to both actions.
// @evidence contracts/testing.md#distinguishing-cases A body check alone accepts both corruptions. An action field alone accepts the substituted output. A legacy mapping must allow repopulation.
// @evidence contracts/testing.md#execution-ownership The test opens only a private store and supplies all bytes without a process.
func TestOverlayActionBinding(t *testing.T) {
  root := t.TempDir()
  store, err := openArtifactStore(root, nil)
  if err != nil {
    t.Fatal(err)
  }
  first, second := strings.Repeat("a", 64), strings.Repeat("b", 64)
  put := func(action, body string) {
    t.Helper()
    if _, err := store.put(action, digestBytes([]byte(body)), int64(len(body)), strings.NewReader(body)); err != nil {
      t.Fatal(err)
    }
  }
  put(first, "left")
  put(second, "next")
  if err := store.close(); err != nil {
    t.Fatal(err)
  }
  store, err = openArtifactStore(root, nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  read := func(action string) string {
    t.Helper()
    raw, err := store.root.ReadFile("overlay/actions/" + action)
    if err != nil {
      t.Fatal(err)
    }
    return string(raw)
  }
  left, next := digestBytes([]byte("left")), digestBytes([]byte("next"))
  check := func(output string) {
    t.Helper()
    value, _, hit, err := store.get(second)
    records, sealErr := readRecordedMappings(store)
    if err != nil || !hit || value.OutputID != output || sealErr != nil || records[first].OutputID != left || records[second] != value {
      t.Fatalf("lookup=%v hit=%v err=%v records=%v err=%v", value, hit, err, records, sealErr)
    }
  }
  check(next)
  original := read(second)
  for _, row := range []struct{ name, record string }{
    {"copied action", read(first)},
    {"substituted output", strings.Replace(original, next, left, 1)},
    {"substituted size", strings.Replace(original, `"size":4`, `"size":3`, 1)},
    {"legacy", `{"outputID":"` + next + `","size":4}`},
  } {
    if err := store.root.WriteFile("overlay/actions/"+second, []byte(row.record), 0600); err != nil {
      t.Fatal(err)
    }
    _, _, hit, lookupErr := store.get(second)
    _, sealErr := readRecordedMappings(store)
    if hit || sealErr == nil || (lookupErr == nil) != (row.name == "legacy") {
      t.Errorf("%s accepted or misclassified: hit=%v lookup=%v sealer=%v", row.name, hit, lookupErr, sealErr)
    }
  }
  put(second, "left")
  check(left)
  if _, _, hit, err := store.get(first); err != nil || !hit || len(store.pins) != 2 {
    t.Errorf("shared body: hit=%v err=%v pins=%d", hit, err, len(store.pins))
  }
}
