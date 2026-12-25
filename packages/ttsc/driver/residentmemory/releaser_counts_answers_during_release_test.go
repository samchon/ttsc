package residentmemory

import (
  "sync/atomic"
  "testing"
  "testing/synctest"
  "time"
)

// TestReleaserCountsAnswersDuringRelease verifies that a release cannot
// consume later answers when it finishes (samchon/ttsc#3084).
//
//  1. Block the first release, triggered by idleness or by heap growth.
//  2. Finish six or seven more answers. No second release may overlap.
//  3. Finish the first release and send one more answer before idleness.
//     Only the eighth answer with enough new growth should start a release.
//
// @evidence contracts/testing.md#behavioral-verification A gated callback counts actual releases before, during and after the overlap.
// @evidence contracts/testing.md#independent-expectations Eight completed answers since a release started meet the count threshold. Seven cannot.
// @evidence contracts/testing.md#distinguishing-cases Both scheduling paths run with a growing heap and a stable one, immediately below and at the count threshold.
// @evidence contracts/testing.md#execution-ownership The fixture supplies heap samples, a virtual clock and a release callback. It never collects the process heap.
func TestReleaserCountsAnswersDuringRelease(t *testing.T) {
  for _, trigger := range []string{"idle", "busy"} {
    t.Run(trigger, func(t *testing.T) {
      for _, overlap := range []int{6, 7} {
        for _, growth := range []bool{false, true} {
          synctest.Test(t, func(t *testing.T) {
            const baseline = 1 << 30
            var heap atomic.Uint64
            heap.Store(3 * baseline)
            var calls atomic.Int32
            finish := make(chan struct{})
            r := New(func() {
              if calls.Add(1) == 1 {
                <-finish
              }
              heap.Store(baseline)
            }, time.Hour)
            r.held = heap.Load
            answer := func() {
              r.BeforeRequest()
              r.AfterAnswer()
              synctest.Wait()
            }
            if trigger == "idle" {
              answer()
              time.Sleep(time.Hour)
              synctest.Wait()
            } else {
              for range 8 {
                answer()
              }
            }
            for range overlap {
              answer()
            }
            if got := calls.Load(); got != 1 {
              t.Errorf("%s: %d releases before unblocking", trigger, got)
            }
            close(finish)
            synctest.Wait()
            want := int32(1)
            if growth {
              heap.Store(3 * baseline)
              if overlap == 7 {
                want++
              }
            }
            answer()
            r.BeforeRequest()
            r.Wait()
            if got := calls.Load(); got != want {
              t.Errorf("%s: releases after %d overlapping answers and one more with growth=%v: got %d, want %d", trigger, overlap, growth, got, want)
            }
          })
        }
      }
    })
  }
}
