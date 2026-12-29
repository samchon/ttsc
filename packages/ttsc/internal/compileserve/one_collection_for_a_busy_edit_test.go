package compileserve

import (
  "sync/atomic"
  "testing"
  "testing/synctest"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// TestOneCollectionForABusyEdit verifies that an edit during a collection
// cannot start another or act on a partial heap sample (#3475).
//
//  1. Hold the collector of a reload or an idle release.
//  2. Answer an edit and a reload before letting that collector finish.
//  3. Reload again, then let the host idle. Each now collects once.
//
// @evidence contracts/testing.md#behavioral-verification The compiler's edit path and the host's idle timer use a gated collector. Its calls are counted directly because concurrent runtime.GC calls can share a cycle.
// @evidence contracts/testing.md#independent-expectations One running collection owns the sample until it returns. A later reload discards a new generation and idleness returns pages.
// @evidence contracts/testing.md#distinguishing-cases Both kinds of worker meet an in-place edit and an unconditional reload. A lost completion suppresses the next collection. A lost deadline suppresses the last release.
// @evidence contracts/testing.md#execution-ownership Each Go subtest owns a scheduler, channels and a virtual clock. No process or system collector starts.
func TestOneCollectionForABusyEdit(t *testing.T) {
  // A size that a later runtime no longer reports must not end the host.
  if size := heapBytes("/ttsc/unknown:bytes"); size != 0 {
    t.Errorf("an unknown size reads as %d", size)
  }
  for _, trigger := range []string{"reload", "idle"} {
    t.Run(trigger, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        var spent garbage
        var calls, rests atomic.Int32
        finish := make(chan struct{})
        collect := func() {
          if calls.Add(1) == 1 {
            <-finish
          }
        }
        rest := func() { rests.Add(1) }
        memory := residentmemory.New(func() {
          rest()
          spent.collect(collect)
        }, time.Hour)
        edit := func(reloaded bool) {
          memory.BeforeRequest()
          spent.afterEdit(memory, reloaded, rest, collect)
          synctest.Wait()
        }
        if trigger == "idle" {
          memory.AfterAnswer()
          time.Sleep(time.Hour)
          synctest.Wait()
        } else {
          edit(true)
        }
        if calls.Load() != 1 {
          close(finish)
          t.Fatal("first collection never started")
        }
        edit(false)
        edit(true)
        if calls.Load() != 1 || rests.Load() != 1 {
          t.Errorf("overlapping edit started a second collection: %d collections, %d rests", calls.Load(), rests.Load())
        }
        close(finish)
        synctest.Wait()
        edit(true)
        if calls.Load() != 2 || rests.Load() != 2 {
          t.Errorf("after another reload: %d collections, %d rests", calls.Load(), rests.Load())
        }
        time.Sleep(time.Hour)
        memory.Wait()
        if calls.Load() != 3 || rests.Load() != 3 {
          t.Errorf("after idle release: %d collections, %d rests", calls.Load(), rests.Load())
        }
      })
    })
  }
}
