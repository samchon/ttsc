package main

import (
  "context"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestPrepareGuardedBudget verifies that only the download owner checks
// transfer capacity, including the final pack marker (#3246).
//
//  1. Fit a body, its archive and its marker at both exact byte limits.
//  2. Exceed each limit independently by one byte.
//  3. Publish a pack while another preparation waits for its guard.
//
// @evidence contracts/testing.md#behavioral-verification The real admission calculation and guard loop run with supplied byte totals and an observed accounting walk.
// @evidence contracts/testing.md#independent-expectations Four body bytes and a 64-digit digest plus newline occupy 69 bytes. The 200-byte archive leaves before the marker arrives.
// @evidence contracts/testing.md#distinguishing-cases A waiter must only account the final population. Reserving before taking the guard visits staging before publication.
// @evidence contracts/testing.md#execution-ownership This unit uses a private store, an authored pack and an immediate wake. No transfer or external process is needed.
func TestPrepareGuardedBudget(t *testing.T) {
  pack := pendingPublicationPack()
  pack.Length = 200
  limit := artifactAccounting{BaseBytes: 8<<30 - 69, StagingBytes: 5<<30 - 204}
  if exceedsRetainedBytes(limit, pack) {
    t.Error("refused the exact limits")
  }
  limit.BaseBytes++
  if !exceedsRetainedBytes(limit, pack) {
    t.Error("marker missing from retained bytes")
  }
  limit.BaseBytes--
  limit.StagingBytes++
  if !exceedsRetainedBytes(limit, pack) {
    t.Error("archive missing from staging bytes")
  }
  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  name := pack.Name + "-" + pack.SHA256
  guard, err := holdPreparation(store, name)
  if err != nil {
    t.Fatal(err)
  }
  defer guard.Close()
  output := digestBytes([]byte("body"))
  manifest := packageartifacts.Manifest{
    Packs:   []packageartifacts.Pack{pack},
    Actions: []packageartifacts.Action{{Pack: pack.Name, OutputID: output, BodyLength: 4}},
  }
  published := false
  store.accountingListed = func(directory string) {
    if !published {
      t.Errorf("charged a waiting peer in %s", directory)
    }
  }
  store.lookAgain = func() <-chan time.Time {
    if published {
      t.Fatal("waited for an admitted pack")
    }
    published = true
    return publishPeerPack(t, store, pack, []byte("body"))
  }
  receipt, err := preparePacks(context.Background(), store, manifest, []string{pack.Name})
  if err != nil || !published || receipt.Requests != 0 || receipt.DownloadedPacks != 0 || receipt.Storage.BaseBytes != 69 {
    t.Fatalf("peer publication: %+v, %v", receipt, err)
  }
}
