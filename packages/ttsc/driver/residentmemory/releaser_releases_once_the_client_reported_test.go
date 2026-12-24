package residentmemory

import (
  "sync/atomic"
  "testing"
  "testing/synctest"
  "time"
)

// TestReleaserReleasesOnceTheClientReported verifies a Releaser releases as
// soon as the client has reported the answers, and only once for them
// (samchon/ttsc#2895).
//
// A watch grows to its largest when its first report is out. A host that waits
// out its idle period holds the garbage of the first load just then.
//
//  1. Answer twice and tell that the client reported: one release starts without
//     the idle period and off the calling goroutine. A request does not stop it,
//     and none follows when the period of the answers ends.
//  2. Tell it again while a release runs: no second one starts beside it, and one
//     follows after the idle period.
//
// @evidence contracts/testing.md#behavioral-verification The actual Releaser runs a supplied release whose calls are counted before and after the idle period.
// @evidence contracts/testing.md#independent-expectations Counts follow from the contract: one release per report, and one more only where a running release may have missed the last answers.
// @evidence contracts/testing.md#distinguishing-cases A release that waits for the period counts none at first, one that leaves the schedule alone counts two at last, and one on the calling goroutine never returns to it.
// @evidence contracts/testing.md#execution-ownership In-package Go unit in a synctest bubble, so an idle period costs no time; no host process or runtime release runs.
func TestReleaserReleasesOnceTheClientReported(t *testing.T) {
  synctest.Test(t, verifyReportedHost)
}

func verifyReportedHost(t *testing.T) {
  var calls atomic.Int32
  unblock := make(chan struct{})
  releaser := New(func() {
    calls.Add(1)
    <-unblock
  }, time.Hour)
  count := func(when string, want int32) {
    t.Helper()
    synctest.Wait()
    if got := calls.Load(); got != want {
      t.Fatalf("releases %s = %d, want %d", when, got, want)
    }
  }

  // 1. The release starts at once and replaces the scheduled one.
  releaser.AfterAnswer()
  releaser.AfterAnswer()
  count("before the report", 0)
  releaser.AfterReport()
  releaser.BeforeRequest()
  count("after the report", 1)
  time.Sleep(2 * time.Hour)
  count("after the idle period of the answers", 1)

  // 2. A running release may have missed the last answers.
  releaser.AfterReport()
  count("beside a running one", 1)
  close(unblock)
  time.Sleep(time.Hour - time.Nanosecond)
  count("before the idle period of the second report", 1)
  time.Sleep(time.Nanosecond)
  count("after the idle period of the second report", 2)
  releaser.Wait()
}
