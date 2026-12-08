package residentmemory

import (
  "testing"
  "time"
)

// TestReleaserRunsOneReleaseAfterEachAnswer verifies a Releaser runs its
// release off the caller, never two at once, and runs one trailing release
// for the answers written during a running one (#2017).
//
// A collection marks from its start, so an answer written during a release
// keeps its garbage through that release; dropping its request left that
// garbage committed while the host idled.
//
//  1. Start a release that blocks, and require AfterAnswer to return while it
//     runs.
//  2. Call AfterAnswer twice more while it runs.
//  3. Unblock it and Wait: exactly two releases ran, the first and one
//     trailing release for both overlapping answers.
//  4. Call AfterAnswer again: one more release runs.
//
// @evidence contracts/testing.md#behavioral-verification The actual Releaser runs a supplied release whose calls are counted and blocked through channels.
// @evidence contracts/testing.md#independent-expectations The expected counts follow from the coalescing contract: answers during a release add one trailing release together, an answer after it adds one.
// @evidence contracts/testing.md#distinguishing-cases A blocking release separates an asynchronous start from a synchronous one, which fails the bounded call instead of hanging, dropped or per-answer overlapping releases from one trailing release, and Wait's join from a race.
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
  if calls != 2 {
    t.Fatalf("releases for one answer and two during it = %d, want 2 (one trailing)", calls)
  }

  releaser.AfterAnswer()
  releaser.Wait()
  if calls != 3 {
    t.Fatalf("releases after the trailing one finished = %d, want 3", calls)
  }
}
