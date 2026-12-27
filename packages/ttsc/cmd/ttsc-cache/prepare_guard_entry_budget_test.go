package main

import (
  "context"
  "errors"
  "os"
  "strings"
  "testing"
  "time"
)

// TestPrepareGuardEntryBudget verifies that a refused pack cannot consume
// the entry needed to reuse an admitted pack (#3341).
//
//  1. Fill five entries with one pack, reject another and reuse the first.
//  2. Refuse the second one entry short, then admit and repair it at ten.
//  3. Let a peer take the guard during the first walk and publish on wake.
//
// @evidence contracts/testing.md#behavioral-verification Prepares two real packs in one store and observes transfer counts, guard identities and warm receipts.
// @evidence contracts/testing.md#independent-expectations Two directories, one body, one marker and one guard occupy five entries per pack. Repair replaces the marker alone.
// @evidence contracts/testing.md#distinguishing-cases Full and one-short stores cannot acquire another permanent guard. A competing creator can still finish a pack that already fits.
// @evidence contracts/testing.md#execution-ownership This Go unit owns the temporary store, three loopback fixtures and a synchronous peer publication. It starts no process.
func TestPrepareGuardEntryBudget(t *testing.T) {
  first, second := newPackFixture(t, "first"), newPackFixture(t, "second")
  store := first.open(t, t.TempDir())
  prepare := func(fixture packFixture, limit int) (preparationReceipt, error) {
    t.Helper()
    store.maxEntries = limit
    return preparePacks(context.Background(), store, fixture.manifest, []string{"base"})
  }
  if receipt, err := prepare(first, 5); err != nil || receipt.DownloadedPacks != 1 {
    t.Fatalf("initial pack: %+v, %v", receipt, err)
  }
  name := "base-" + second.manifest.Packs[0].SHA256
  guard := "base/staging/" + name + ".guard"
  for _, limit := range []int{5, 9} {
    receipt, err := prepare(second, limit)
    if err == nil || !strings.Contains(err.Error(), "entry count policy") || receipt.Requests != 0 || second.requests.Load() != 0 {
      t.Fatalf("refusal at %d entries: %+v, %v", limit, receipt, err)
    }
    receipt, err = prepare(first, 5)
    if err != nil || receipt.Requests != 0 || receipt.Storage.StagingFiles != 1 || first.requests.Load() != 1 {
      t.Fatalf("refused guard disabled warm preparation: %+v, %v", receipt, err)
    }
    if _, err := store.root.Lstat(guard); !errors.Is(err, os.ErrNotExist) {
      t.Fatalf("guard after refusal: %v", err)
    }
  }
  if receipt, err := prepare(second, 10); err != nil || receipt.DownloadedPacks != 1 {
    t.Fatalf("second pack: %+v, %v", receipt, err)
  }
  before, err := store.root.Lstat(guard)
  if err != nil {
    t.Fatal(err)
  }
  if err := store.root.Remove("base/packs/" + name + "/.complete"); err != nil {
    t.Fatal(err)
  }
  if receipt, err := prepare(second, 10); err != nil || receipt.DownloadedPacks != 1 || second.requests.Load() != 2 {
    t.Fatalf("repair: %+v, %v", receipt, err)
  }
  if after, err := store.root.Lstat(guard); err != nil || !os.SameFile(before, after) {
    t.Fatalf("repair replaced the existing guard: %v", err)
  }

  peer := newPackFixture(t, "body")
  pack := peer.manifest.Packs[0]
  stage := "base/staging/base-" + pack.SHA256 + ".stage"
  var holder *os.File
  store.accountingListed = func(directory string) {
    if directory != "base/packs" || holder != nil {
      return
    }
    var err error
    holder, err = holdPreparation(store, pack.Name+"-"+pack.SHA256)
    if err != nil {
      t.Fatal(err)
    }
    t.Cleanup(func() { holder.Close() })
    // Counting this partial transfer beside another copy exceeds 15.
    if err := store.root.Mkdir(stage, 0700); err != nil {
      t.Fatal(err)
    }
  }
  published := false
  store.lookAgain = func() <-chan time.Time {
    if published || holder == nil {
      t.Fatal("unexpected wait for peer publication")
    }
    published = true
    if err := store.root.Remove(stage); err != nil {
      t.Fatal(err)
    }
    return publishPeerPack(t, store, pack, []byte("body"))
  }
  if receipt, err := prepare(peer, 15); err != nil || !published || receipt.Requests != 0 || peer.requests.Load() != 0 {
    t.Fatalf("peer publication: %+v, %v", receipt, err)
  }
}
