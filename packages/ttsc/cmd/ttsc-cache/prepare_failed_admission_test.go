package main

import (
  "context"
  "errors"
  "net/http"
  "net/http/httptest"
  "os"
  "strings"
  "testing"
  "time"
)

// Verifies that a failed transfer holds capacity until cleanup and then
// releases it to another pack (#3562).
//
//  1. Reuse a cached pack and request a missing one during another transfer.
//  2. Cancel the waiter and return a transfer error to the first pack.
//  3. Require the stage to be gone and admit the second pack on retry.
//
// @evidence contracts/testing.md#behavioral-verification The first HTTP handler runs the competing preparation before returning 503. Both stores use real rooted files.
// @evidence contracts/testing.md#independent-expectations The cached pack costs five entries and one initial request. The retry needs five more entries alongside the failed transfer's guard.
// @evidence contracts/testing.md#distinguishing-cases Eight free entries would fit two staged directories, the first guard and the second pack. Only a cold request should wait.
// @evidence contracts/testing.md#execution-ownership This Go unit owns the loopback servers and store. Closing the failing server joins the nested preparation before the retry.
func TestPrepareFailedPackReleasesCapacity(t *testing.T) {
  first, second := newPackFixture(t, "left"), newPackFixture(t, "next")
  root := t.TempDir()
  owner, peer := first.open(t, root), second.open(t, root)
  owner.maxEntries, peer.maxEntries = 13, 13
  cached := newPackFixture(t, "kept")
  if _, err := preparePacks(context.Background(), owner, cached.manifest, []string{"base"}); err != nil {
    t.Fatal(err)
  }
  ctx, cancel := context.WithCancel(context.Background())
  defer cancel()
  peer.lookAgain = func() <-chan time.Time {
    cancel()
    return nil
  }
  var warm, other preparationReceipt
  var warmErr, otherErr error
  server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
    warm, warmErr = preparePacks(ctx, peer, cached.manifest, []string{"base"})
    other, otherErr = preparePacks(ctx, peer, second.manifest, []string{"base"})
    w.WriteHeader(http.StatusServiceUnavailable)
  }))
  first.manifest.Packs[0].URL = server.URL
  receipt, err := preparePacks(context.Background(), owner, first.manifest, []string{"base"})
  server.Close()
  if err == nil || !strings.Contains(err.Error(), "HTTP 503") || receipt.Requests != 1 {
    t.Fatalf("failed transfer: %+v, %v", receipt, err)
  }
  if warmErr != nil || warm.Requests != 0 || cached.requests.Load() != 1 {
    t.Fatalf("cached pack waited during transfer: %+v, %v", warm, warmErr)
  }
  if !errors.Is(otherErr, context.Canceled) || other.Requests != 0 || second.requests.Load() != 0 {
    t.Fatalf("second pack entered during transfer: %+v, %v", other, otherErr)
  }
  stage := "base/staging/base-" + first.manifest.Packs[0].SHA256 + ".stage"
  if _, err := owner.root.Lstat(stage); !errors.Is(err, os.ErrNotExist) {
    t.Fatalf("stage after failed transfer: %v", err)
  }
  peer.maxEntries = 11
  peer.lookAgain = func() <-chan time.Time {
    t.Fatal("capacity remained locked after transfer failure")
    return nil
  }
  retry, err := preparePacks(context.Background(), peer, second.manifest, []string{"base"})
  if err != nil || retry.DownloadedPacks != 1 || retry.Storage.StagingFiles != 3 || second.requests.Load() != 1 {
    t.Fatalf("retry after transfer failure: %+v, %v", retry, err)
  }
}
