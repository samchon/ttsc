package main

import (
  "context"
  "errors"
  "os"
  "strings"
  "testing"
)

// TestPrepareEntryBudget verifies that a pack fits the retained entry limit
// before its owner downloads it (#3321).
//
//  1. Refuse one body at four entries and admit it at five with two actions.
//  2. Admit two bodies, remove the marker and block one body with a directory.
//  3. Keep an unrelated directory and refuse the repair one entry short.
//  4. Bound the walk through the blocker and repair at the exact limit.
//
// @evidence contracts/testing.md#behavioral-verification Calls preparePacks and checks both the loopback request count and the resulting store.
// @evidence contracts/testing.md#independent-expectations The guard, pack directory, bodies directory and marker take four entries. Each distinct body and unrelated directory takes one more.
// @evidence contracts/testing.md#distinguishing-cases A missing marker grows the population. A blocker with children shrinks it, but the walk must still count all of them.
// @evidence contracts/testing.md#execution-ownership The test owns both temporary stores and loopback servers and starts no external process.
func TestPrepareEntryBudget(t *testing.T) {
  check := func(fixture packFixture, store *artifactStore, limit int, admit bool) {
    t.Helper()
    store.maxEntries = limit
    before := fixture.requests.Load()
    receipt, err := preparePacks(context.Background(), store, fixture.manifest, []string{"base"})
    requests := fixture.requests.Load() - before
    if admit {
      if err != nil || requests != 1 || receipt.DownloadedPacks != 1 {
        t.Fatalf("admission at %d entries: %d requests, %+v, %v", limit, requests, receipt, err)
      }
      return
    }
    if requests != 0 || receipt.Requests != 0 || receipt.DownloadedPacks != 0 {
      t.Fatalf("entry limit reached after transfer: %d requests, %+v, %v", requests, receipt, err)
    }
    if err == nil || !strings.Contains(err.Error(), "entry count policy") {
      t.Fatalf("expected refusal at %d entries, got %v", limit, err)
    }
  }

  one := newPackFixture(t, "body")
  shared := one.manifest.Actions[0]
  shared.ActionID = strings.Repeat("b", 64)
  one.manifest.Actions = append(one.manifest.Actions, shared)
  empty := one.open(t, t.TempDir())
  check(one, empty, 4, false)
  if _, err := empty.root.Lstat("base/packs/base-" + one.manifest.Packs[0].SHA256); !errors.Is(err, os.ErrNotExist) {
    t.Fatalf("refused pack directory: %v", err)
  }
  check(one, empty, 5, true)

  two := newPackFixture(t, "first", "second")
  store := two.open(t, t.TempDir())
  check(two, store, 6, true)
  final := "base/packs/base-" + two.manifest.Packs[0].SHA256
  body := final + "/bodies/" + two.outputs[0]
  for _, name := range []string{final + "/.complete", body} {
    if err := store.root.Remove(name); err != nil {
      t.Fatal(err)
    }
  }
  other := body + "-other"
  for _, name := range []string{body, other} {
    if err := store.root.Mkdir(name, 0700); err != nil {
      t.Fatal(err)
    }
  }
  check(two, store, 6, false)
  for _, name := range []string{body + "/a", body + "/b"} {
    if err := store.root.WriteFile(name, []byte("x"), 0600); err != nil {
      t.Fatal(err)
    }
  }
  // Eight entries to visit even though only seven would remain.
  check(two, store, 7, false)
  if err := store.root.Remove(body + "/b"); err != nil {
    t.Fatal(err)
  }
  check(two, store, 7, true)
  if info, err := store.root.Lstat(other); err != nil || !info.IsDir() {
    t.Fatalf("unrelated directory after repair: %v, %v", info, err)
  }
}
