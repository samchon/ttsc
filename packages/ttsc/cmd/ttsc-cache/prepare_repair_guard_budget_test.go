package main

import (
  "context"
  "errors"
  "os"
  "strings"
  "testing"
)

// TestPrepareRepairGuardBudget verifies that a failed repair leaves enough
// room to account for the damaged pack and retry (#3383).
//
//  1. Fill five entries with a pack whose body is a nonempty directory.
//  2. Refuse a repair at five before creating the guard or starting a transfer.
//  3. At six, remove a listed entry and fail the transfer with a short archive.
//  4. Retry with the same guard and require a warm hit at five.
//
// @evidence contracts/testing.md#behavioral-verification Calls preparePacks and observes requests, guard identity and the next preparation after failure.
// @evidence contracts/testing.md#independent-expectations Two parent directories, the marker, the blocking directory and its child fill five slots. The guard needs a sixth until repair replaces the blocker.
// @evidence contracts/testing.md#distinguishing-cases The guard must fit before publication. An entry removed during the walk consumes only a visit, and an existing guard needs no second slot.
// @evidence contracts/testing.md#execution-ownership This Go unit owns a private store and a loopback pack fixture. It starts no process.
func TestPrepareRepairGuardBudget(t *testing.T) {
  fixture := newPackFixture(t, "body")
  store := fixture.open(t, t.TempDir())
  pack := &fixture.manifest.Packs[0]
  name := "base-" + pack.SHA256
  final := "base/packs/" + name
  guard := "base/staging/" + name + ".guard"
  body := final + "/bodies/" + fixture.outputs[0]
  if err := store.root.MkdirAll(body, 0700); err != nil {
    t.Fatal(err)
  }
  if err := store.root.WriteFile(body+"/child", nil, 0600); err != nil {
    t.Fatal(err)
  }
  if err := store.root.WriteFile(final+"/.complete", []byte(pack.SHA256+"\n"), 0600); err != nil {
    t.Fatal(err)
  }
  prepare := func(limit int) (preparationReceipt, error) {
    store.maxEntries = limit
    return preparePacks(context.Background(), store, fixture.manifest, []string{"base"})
  }

  pack.Length++
  receipt, err := prepare(5)
  if err == nil || !strings.Contains(err.Error(), "entry count policy") || receipt.Requests != 0 || fixture.requests.Load() != 0 {
    t.Fatalf("repair spent replacement credit on its guard: %+v, %v", receipt, err)
  }
  if _, err := store.root.Lstat(guard); !errors.Is(err, os.ErrNotExist) {
    t.Fatalf("guard after refusal: %v", err)
  }

  if err := store.root.WriteFile("overlay/staging/transient", nil, 0600); err != nil {
    t.Fatal(err)
  }
  removed := false
  store.accountingListed = func(directory string) {
    if directory == "overlay/staging" && !removed {
      if err := store.root.Remove("overlay/staging/transient"); err != nil {
        t.Fatal(err)
      }
      removed = true
    }
  }
  receipt, err = prepare(6)
  if !removed || err == nil || !strings.Contains(err.Error(), "wrong compressed length") || fixture.requests.Load() != 1 {
    t.Fatalf("first transfer: removed=%v, %+v, %v", removed, receipt, err)
  }
  before, err := store.root.Lstat(guard)
  if err != nil {
    t.Fatal(err)
  }
  pack.Length--
  if receipt, err = prepare(6); err != nil || receipt.DownloadedPacks != 1 || fixture.requests.Load() != 2 {
    t.Fatalf("retry after failed transfer: %+v, %v", receipt, err)
  }
  if after, err := store.root.Lstat(guard); err != nil || !os.SameFile(before, after) {
    t.Fatalf("retry replaced the guard: %v", err)
  }
  if receipt, err = prepare(5); err != nil || receipt.Requests != 0 || fixture.requests.Load() != 2 {
    t.Fatalf("warm preparation after repair: %+v, %v", receipt, err)
  }
}
