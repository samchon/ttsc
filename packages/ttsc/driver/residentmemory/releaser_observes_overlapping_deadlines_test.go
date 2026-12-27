package residentmemory

import (
  "sync/atomic"
  "testing"
  "testing/synctest"
  "time"
)

// TestReleaserObservesOverlappingDeadlines verifies that an idle deadline
// belongs to the latest answer even during another release (#3214).
//
//  1. Hold one release while another answer starts an idle period.
//  2. Finish before or after the deadline, or cancel or replace the answer.
//  3. Check the exact number of releases at completion and at the next deadline.
//
// @evidence contracts/testing.md#behavioral-verification The production timer and release callback run against a virtual clock with a gated first release.
// @evidence contracts/testing.md#independent-expectations The next release is due one hour after the latest answer and can never precede completion of the first.
// @evidence contracts/testing.md#distinguishing-cases Retrying at hourly intervals loses the elapsed deadline. Unconditional catch-up ignores cancellation, replacement or the remaining idle time.
// @evidence contracts/testing.md#execution-ownership Each case owns its clock, callback and heap reading. No host, garbage collector or real sleep participates.
func TestReleaserObservesOverlappingDeadlines(t *testing.T) {
  for _, scenario := range []string{"expired", "early", "cancelled", "replaced"} {
    t.Run(scenario, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        finish := make(chan struct{})
        var calls atomic.Int32
        r := New(func() {
          if calls.Add(1) == 1 {
            <-finish
          }
        }, time.Hour)
        r.held = func() uint64 { return 1 }
        r.AfterAnswer()
        time.Sleep(time.Hour)
        synctest.Wait()
        r.BeforeRequest()
        r.AfterAnswer()
        if scenario != "early" {
          time.Sleep(3 * time.Hour)
          synctest.Wait()
          switch scenario {
          case "cancelled":
            r.BeforeRequest()
          case "replaced":
            r.AfterAnswer()
          }
        }
        time.Sleep(30 * time.Minute)
        synctest.Wait()
        if got := calls.Load(); got != 1 {
          t.Errorf("overlapping callbacks = %d", got)
        }
        close(finish)
        synctest.Wait()
        want := int32(1)
        if scenario == "expired" {
          want = 2
        }
        if got := calls.Load(); got != want {
          t.Errorf("%s: calls at completion = %d, want %d", scenario, got, want)
        }
        time.Sleep(30*time.Minute - time.Nanosecond)
        synctest.Wait()
        if got := calls.Load(); got != want {
          t.Errorf("before next deadline = %d, want %d", got, want)
        }
        time.Sleep(time.Nanosecond)
        synctest.Wait()
        if scenario != "cancelled" {
          want = 2
        }
        if got := calls.Load(); got != want {
          t.Errorf("at next deadline = %d, want %d", got, want)
        }
        r.Wait()
        if got := calls.Load(); got != want {
          t.Errorf("after joining = %d, want %d", got, want)
        }
      })
    })
  }
}
