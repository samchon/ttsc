package residentmemory

import (
  "sync/atomic"
  "testing"
  "testing/synctest"
  "time"
)

// TestReleaserCoordinatesCollections verifies that an early collection
// cannot compete with a release or postpone returning pages (#3475).
//
//  1. Collect on answer seven. The busy release takes precedence on the
//     first answer at or beyond eight that finds the worker free.
//  2. Grow the heap by exactly half and collect. One more byte of growth
//     still triggers a release because only a release resets the baseline.
//  3. Hold another collection past its idle deadline. It must return
//     pages after it finishes, unless a request cancelled the deadline.
//
// @evidence contracts/testing.md#behavioral-verification The Releaser schedules counted callbacks with controlled heap readings. Gates hold a collection across a request or deadline.
// @evidence contracts/testing.md#independent-expectations Eight answers and growth above half a GiB justify another release after one GiB remains. A collection returns no pages and cannot replace that release.
// @evidence contracts/testing.md#distinguishing-cases The eighth answer arrives before or after completion. Exact growth and one byte more distinguish a stale baseline. An elapsed deadline and its cancellation distinguish deferred release from unconditional repetition.
// @evidence contracts/testing.md#execution-ownership In-package Go unit with virtual time and private callbacks. No host process or real heap collection is needed.
func TestReleaserCoordinatesCollections(t *testing.T) {
  for _, scenario := range []string{"early", "overlap", "cancel"} {
    t.Run(scenario, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        const gibibyte = 1 << 30
        var heap atomic.Uint64
        heap.Store(2 * gibibyte)
        var releases, collections atomic.Int32
        r := New(func() {
          releases.Add(1)
          heap.Store(gibibyte)
        }, time.Hour)
        r.held = heap.Load
        answer := func(gate <-chan struct{}) {
          r.BeforeRequest()
          r.AfterAnswerWithCollection(func() func() {
            return func() {
              collections.Add(1)
              if gate != nil {
                <-gate
              }
            }
          })
          synctest.Wait()
        }
        check := func(stage string, wantCollections, wantReleases int32) {
          t.Helper()
          if collections.Load() != wantCollections || releases.Load() != wantReleases {
            t.Errorf("%s: %d collections and %d releases, want %d and %d", stage, collections.Load(), releases.Load(), wantCollections, wantReleases)
          }
        }
        for range 6 {
          r.AfterAnswer()
        }
        first := make(chan struct{})
        answer(first)
        check("seventh", 1, 0)
        if scenario == "overlap" {
          answer(nil)
          check("eighth during collection", 1, 0)
        }
        close(first)
        synctest.Wait()
        answer(nil)
        check("busy release", 1, 1)

        heap.Store(gibibyte + gibibyte/2)
        for range 7 {
          r.AfterAnswer()
        }
        answer(nil)
        check("exactly half", 2, 1)
        heap.Add(1)
        answer(nil)
        check("more than half", 2, 2)

        last := make(chan struct{})
        answer(last)
        time.Sleep(time.Hour)
        synctest.Wait()
        check("expired during collection", 3, 2)
        if scenario == "cancel" {
          r.BeforeRequest()
        }
        close(last)
        r.Wait()
        if scenario == "cancel" {
          check("cancelled", 3, 2)
        } else {
          check("after deadline", 3, 3)
        }
      })
    })
  }
}
