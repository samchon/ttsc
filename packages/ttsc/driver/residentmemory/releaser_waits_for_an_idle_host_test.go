package residentmemory

import (
  "sync/atomic"
  "testing"
  "time"
)

// TestReleaserWaitsForAnIdleHost verifies a Releaser releases once after a
// burst of answers, only when the idle period passes without a request, and
// off the answering goroutine (#2017).
//
// A release forces a full collection, so one per answer charged every watch
// cycle a collection and faulted the returned pages back in for the next
// check.
//
//  1. Answer three times under an hour-long idle period, then let the period
//     end: exactly one release runs, and the answers returned before it.
//  2. Answer, then receive a request: no release runs, and none is left
//     scheduled.
//  3. Answer under a short idle period while a release blocks: AfterAnswer
//     returns at once, and the release runs once the period passes.
//  4. Fire the timer of an earlier answer and one of a cancelled answer: neither
//     releases.
//
// @evidence contracts/testing.md#behavioral-verification The actual Releaser schedules a supplied release whose calls are counted; the test ends an idle period by resetting the in-package timer instead of sleeping for it.
// @evidence contracts/testing.md#independent-expectations Counts follow from the contract: one release per burst after idleness, none after a request.
// @evidence contracts/testing.md#distinguishing-cases A release per answer counts three, a request that does not cancel counts one, and a release on the answering goroutine fails the bounded call.
// @evidence contracts/testing.md#execution-ownership In-package Go unit with runtime timers and goroutines only; no host process or runtime release runs.
func TestReleaserWaitsForAnIdleHost(t *testing.T) {
  // 1. A burst of answers shares one release after the idle period.
  var calls atomic.Int32
  releaser := New(func() { calls.Add(1) }, time.Hour)
  releaser.AfterAnswer()
  releaser.AfterAnswer()
  releaser.AfterAnswer()
  if got := calls.Load(); got != 0 {
    t.Fatalf("releases before the idle period = %d, want 0", got)
  }
  endIdlePeriod(releaser)
  releaser.Wait()
  if got := calls.Load(); got != 1 {
    t.Fatalf("releases for a burst of three answers = %d, want 1", got)
  }

  // 2. A request cancels the scheduled release.
  releaser.AfterAnswer()
  releaser.BeforeRequest()
  releaser.Wait()
  if got := calls.Load(); got != 1 {
    t.Fatalf("releases after a cancelling request = %d, want 1", got)
  }

  // 3. The release runs off the answering goroutine.
  unblock := make(chan struct{})
  blocking := New(func() {
    calls.Add(1)
    <-unblock
  }, time.Millisecond)
  answered := make(chan struct{})
  go func() {
    blocking.AfterAnswer()
    close(answered)
  }()
  select {
  case <-answered:
  case <-time.After(5 * time.Second):
    t.Fatal("AfterAnswer waited for its release")
  }
  close(unblock)
  blocking.Wait()
  if got := calls.Load(); got != 2 {
    t.Fatalf("releases after the short idle period = %d, want 2", got)
  }

  // 4. A timer that already fired for an earlier answer, or for a cancelled
  // one, finds its turn gone.
  late := New(func() { calls.Add(1) }, time.Hour)
  late.AfterAnswer()
  earlier := late.generation
  late.AfterAnswer()
  late.done.Add(1)
  late.fire(earlier)
  late.BeforeRequest()
  late.done.Add(1)
  late.fire(late.generation)
  late.Wait()
  if got := calls.Load(); got != 2 {
    t.Fatalf("releases after two late timers = %d, want 2", got)
  }
}

// endIdlePeriod fires the scheduled release now, as if the period had passed.
func endIdlePeriod(r *Releaser) {
  r.mutex.Lock()
  defer r.mutex.Unlock()
  r.timer.Reset(0)
}
