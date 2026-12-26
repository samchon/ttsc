package main

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestOverlayMappings verifies that a publisher and a lookup accept the same records.
//
//  1. Publish an empty body with an explicit zero length.
//  2. Remove the size, replace it with null or exceed the body budget.
//  3. Put a link in place of a valid mapping and compare both readers.
//
// @evidence contracts/testing.md#behavioral-verification Both readers see the same stored output through their normal entry points.
// @evidence contracts/testing.md#independent-expectations The empty body digest comes from the literal empty input. Only an explicit zero names its length.
// @evidence contracts/testing.md#distinguishing-cases A valid empty record, absent and invalid sizes, an alias and a missing record have distinct outcomes.
// @evidence contracts/testing.md#execution-ownership The test owns all mappings and bodies in one temporary directory and calls no process.
func TestOverlayMappings(t *testing.T) {
  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  action := strings.Repeat("b", 64)
  sum := sha256.Sum256(nil)
  output := hex.EncodeToString(sum[:])
  if _, err := store.put(action, output, 0, strings.NewReader("")); err != nil {
    t.Fatal(err)
  }
  index := filepath.Join(store.path, "overlay", "actions", action)
  check := func(label string, valid bool) {
    t.Helper()
    value, _, hit, lookupErr := store.get(action)
    records, recordErr := readRecordedMappings(store)
    if valid {
      if lookupErr != nil || !hit || value.OutputID != output || value.Size != 0 || recordErr != nil || records[action] != value {
        t.Errorf("%s: lookup=%+v hit=%v err=%v records=%v err=%v", label, value, hit, lookupErr, records, recordErr)
      }
    } else if hit || lookupErr == nil || recordErr == nil {
      t.Errorf("%s: hit=%v lookup=%v publisher=%v", label, hit, lookupErr, recordErr)
    }
  }
  check("zero", true)
  copy := filepath.Join(store.path, "receipts", "original")
  if err := os.Rename(index, copy); err != nil {
    t.Fatal(err)
  }
  if _, _, hit, err := store.get(action); hit || err != nil {
    t.Fatalf("missing mapping: hit=%v err=%v", hit, err)
  }
  for _, suffix := range []string{"", `,"size":null`, `,"size":-1`, `,"size":536870913`} {
    if err := os.WriteFile(index, []byte(`{"outputID":"`+output+`"`+suffix+`}`), 0600); err != nil {
      t.Fatal(err)
    }
    check("invalid length "+suffix, false)
  }
  if err := os.Remove(index); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink(filepath.Join("..", "..", "receipts", "original"), index); err == nil {
    check("linked action", false)
  }
}
