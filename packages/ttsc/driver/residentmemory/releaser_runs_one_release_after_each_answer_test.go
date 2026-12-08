package residentmemory

import (
  "testing"
  "time"
)

// TestReleaserRunsOneReleaseAfterEachAnswer verifies a Releaser runs its
// release off the caller, never two at once, and again after one finishes
// (#2017).
//
//  1. Start a release that blocks, and require AfterAnswer to return while it
//     runs.
//  2. Call AfterAnswer twice more while it runs: no second release starts.
//  3. Unblock it and Wait: exactly one release ran.
//  4. Call AfterAnswer again: a new release runs.
//
// @evidence contracts/testing.md#behavioral-verification The actual Releaser runs a supplied release whose calls are counted and blocked through channels.
// @evidence contracts/testing.md#independent-expectations The expected counts follow from the single-flight contract: answers during a release add none, an answer after it adds one.
// @evidence contracts/testing.md#distinguishing-cases A blocking release separates an asynchronous start from a synchronous one, which fails the bounded call instead of hanging, overlapping answers from serial ones, and Wait's join from a race.
// @evidence contracts/testing.md#execution-ownership In-package Go unit with only goroutines and channels; no host process or runtime release runs.
func TestReleaserRunsOneReleaseAfterEachAnswer(t *testing.T) {
  started := make(chan struct{}, 4)
  unblock := make(chan struct{})
  calls := 0
  releaser := New(func() {
    calls++
    started <- struct{}{}
    <-unblock
  })

  // AfterAnswer must return while its release blocks; a synchronous release
  // would hang here, so the call is bounded.
  answered := make(chan struct{})
  go func() {
    releaser.AfterAnswer()
    close(answered)
  }()
  select {
  case <-answered:
  case <-time.After(5 * time.Second):
    t.Fatal("AfterAnswer waited for its release")
  }
  <-started
  releaser.AfterAnswer()
  releaser.AfterAnswer()
  close(unblock)
  releaser.Wait()
  if calls != 1 {
    t.Fatalf("releases while one ran = %d, want 1", calls)
  }
  if len(started) != 0 {
    t.Fatalf("an overlapping answer started %d more releases", len(started))
  }

  releaser.AfterAnswer()
  releaser.Wait()
  if calls != 2 {
    t.Fatalf("releases after the first finished = %d, want 2", calls)
  }
}
