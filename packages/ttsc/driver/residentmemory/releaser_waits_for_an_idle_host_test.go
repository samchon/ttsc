package residentmemory

import (
  "sync/atomic"
  "testing"
  "testing/synctest"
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
//  3. Answer a host whose release blocks: AfterAnswer returns without it, and the
//     release runs once the period passes.
//  4. Fire the timer of an earlier answer and one of a cancelled answer: neither
//     releases.
//
// @evidence contracts/testing.md#behavioral-verification The actual Releaser schedules a supplied release whose calls are counted on both sides of the idle period.
// @evidence contracts/testing.md#independent-expectations Counts follow from the contract: one release per burst after idleness, none after a request.
// @evidence contracts/testing.md#distinguishing-cases A release per answer counts three, a request that does not cancel counts one, and a release on the answering goroutine never returns to it.
// @evidence contracts/testing.md#execution-ownership In-package Go unit in a synctest bubble, so an idle period costs no time; no host process or runtime release runs.
func TestReleaserWaitsForAnIdleHost(t *testing.T) { synctest.Test(t, verifyIdleHost) }

func verifyIdleHost(t *testing.T) {
  // 1. A burst of answers shares one release after the idle period.
  var calls atomic.Int32
  releaser := New(func() { calls.Add(1) }, time.Hour)
  releaser.AfterAnswer()
  releaser.AfterAnswer()
  releaser.AfterAnswer()
  time.Sleep(time.Hour - time.Nanosecond)
  synctest.Wait()
  if got := calls.Load(); got != 0 {
    t.Fatalf("releases before the idle period = %d, want 0", got)
  }
  time.Sleep(time.Hour)
  synctest.Wait()
  if got := calls.Load(); got != 1 {
    t.Fatalf("releases for a burst of three answers = %d, want 1", got)
  }

  // 2. A request cancels the scheduled release.
  releaser.AfterAnswer()
  releaser.BeforeRequest()
  time.Sleep(2 * time.Hour)
  synctest.Wait()
  if got := calls.Load(); got != 1 {
    t.Fatalf("releases after a cancelling request = %d, want 1", got)
  }

  // 3. The release runs off the answering goroutine.
  unblock := make(chan struct{})
  blocking := New(func() {
    calls.Add(1)
    <-unblock
  }, time.Hour)
  blocking.AfterAnswer()
  if got := calls.Load(); got != 1 {
    t.Fatalf("releases when AfterAnswer returned = %d, want 1", got)
  }
  close(unblock)
  blocking.Wait()
  if got := calls.Load(); got != 2 {
    t.Fatalf("releases after another idle period = %d, want 2", got)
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
