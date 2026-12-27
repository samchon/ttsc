package main

import (
  "context"
  "errors"
  "os"
  "strings"
  "testing"
  "time"
)

// Verifies that two packs cannot both use the last space in a root (#3562).
//
//  1. Leave room for one pack by entry count or by logical base bytes.
//  2. Start a second pack after the first has counted the base directories.
//  3. Wake the waiter after publication and require refusal before transfer.
//  4. Reuse the first pack at the exact limit.
//
// @evidence contracts/testing.md#behavioral-verification Two independent stores run preparePacks over the same root. The overlay listing pauses the first admission after both base walks.
// @evidence contracts/testing.md#independent-expectations One pack adds two directories, one guard, a four-byte body and a 65-byte marker. The overlay file costs one entry.
// @evidence contracts/testing.md#distinguishing-cases Each limit independently allows either download alone. Per-pack locking lets the second publish before the first finishes counting.
// @evidence contracts/testing.md#execution-ownership This Go unit owns both budget cases, two loopback fixtures per case and a joined waiter. Channels determine the order.
func TestPrepareConcurrentPackBudget(t *testing.T) {
  for _, row := range []struct {
    name    string
    entries int
    base    int64
    refusal string
  }{
    {"entries", 6, 0, "entry count policy"},
    {"bytes", 12, 8<<30 - 69, "preparation byte policy"},
  } {
    t.Run(row.name, func(t *testing.T) {
      first, second := newPackFixture(t, "left"), newPackFixture(t, "next")
      root := t.TempDir()
      owner, peer := first.open(t, root), second.open(t, root)
      owner.maxEntries, peer.maxEntries = row.entries, row.entries
      if err := owner.root.WriteFile("overlay/bodies/other", nil, 0600); err != nil {
        t.Fatal(err)
      }
      if row.base > 0 {
        file, err := owner.root.OpenFile("base/packs/other", os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
        if err != nil {
          t.Fatal(err)
        }
        if err := errors.Join(sizeSparsePack(file, row.base), file.Close()); err != nil {
          t.Fatal(err)
        }
      }

      waiting, wake, done := make(chan struct{}), make(chan time.Time), make(chan struct{})
      ctx, cancel := context.WithCancel(context.Background())
      defer cancel()
      waited := false
      peer.lookAgain = func() <-chan time.Time {
        if waited {
          cancel()
          return nil
        }
        waited = true
        close(waiting)
        return wake
      }
      var other preparationReceipt
      var otherErr error
      started := false
      owner.accountingListed = func(directory string) {
        if directory != "overlay/bodies" || started {
          return
        }
        started = true
        go func() {
          other, otherErr = preparePacks(ctx, peer, second.manifest, []string{"base"})
          close(done)
        }()
        select {
        case <-waiting:
        case <-done:
        }
      }
      receipt, err := preparePacks(context.Background(), owner, first.manifest, []string{"base"})
      if !started {
        t.Fatalf("first pack never counted the overlay, got %v", err)
      }
      close(wake)
      <-done
      if !waited || otherErr == nil || !strings.Contains(otherErr.Error(), row.refusal) || other.Requests != 0 || second.requests.Load() != 0 {
        t.Fatalf("second pack spent the same capacity in %s: %+v, %v", row.name, other, otherErr)
      }
      if err != nil || receipt.DownloadedPacks != 1 || receipt.Storage.BaseBytes != row.base+69 || receipt.Storage.StagingFiles != 1 {
        t.Fatalf("first publication: %+v, %v", receipt, err)
      }
      warm, err := preparePacks(context.Background(), owner, first.manifest, []string{"base"})
      if err != nil || warm.Requests != 0 || first.requests.Load() != 1 || warm.Storage != receipt.Storage {
        t.Fatalf("warm receipt after refusal: %+v, %v", warm, err)
      }
    })
  }
}
