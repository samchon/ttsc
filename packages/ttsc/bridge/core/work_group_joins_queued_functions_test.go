package core_test

import (
  "sync/atomic"
  "testing"
  "testing/synctest"

  "github.com/microsoft/TypeScript/tsc/shim/core"
)

// TestWorkGroupJoinsQueuedFunctions verifies that callers can name and use the
// compiler's work group with either scheduling policy (samchon/ttsc#3078).
//
//  1. Queue three blocking callbacks with one or two workers.
//  2. Observe whether Queue starts them before RunAndWait.
//  3. Start the join and count how many callbacks can enter together.
//  4. Release the callbacks and require every one to finish before return.
//
// @evidence contracts/testing.md#behavioral-verification An external caller constructs the exported group, queues work and joins it.
// @evidence contracts/testing.md#independent-expectations A single worker defers every callback to the join. Two workers can start two callbacks before the join.
// @evidence contracts/testing.md#distinguishing-cases Three pending callbacks distinguish a bounded group from both serial and unlimited execution.
// @evidence contracts/testing.md#execution-ownership A synctest bubble waits for blocked goroutines without wall-clock thresholds or external processes.
func TestWorkGroupJoinsQueuedFunctions(t *testing.T) {
  for _, workers := range []int{1, 2} {
    synctest.Test(t, func(t *testing.T) {
      var group core.WorkGroup = core.NewWorkGroup(workers)
      release := make(chan struct{})
      joined := make(chan int32, 1)
      var started, finished atomic.Int32
      for range 3 {
        group.Queue(func() {
          started.Add(1)
          <-release
          finished.Add(1)
        })
      }
      synctest.Wait()
      before := int(started.Load())
      go func() {
        group.RunAndWait()
        joined <- finished.Load()
      }()
      synctest.Wait()
      active := int(started.Load())
      close(release)
      completed := <-joined
      if workers == 1 && before != 0 || workers == 2 && before != 2 || active != workers || completed != 3 {
        t.Errorf("workers=%d before=%d active=%d finished=%d", workers, before, active, completed)
      }
    })
  }
}
