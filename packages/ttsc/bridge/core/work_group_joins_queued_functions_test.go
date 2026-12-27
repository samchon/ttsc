package core_test

import (
  "sync/atomic"
  "testing"
  "testing/synctest"

  "github.com/microsoft/TypeScript/tsc/shim/core"
)

// TestWorkGroupJoinsQueuedFunctions verifies that callers can name and use the
// compiler's work group under all three scheduling policies (samchon/ttsc#3078).
//
//  1. Queue three blocking callbacks with one worker, two or no limit.
//  2. Observe whether Queue starts them before RunAndWait.
//  3. Start the join and count how many callbacks can enter together.
//  4. Release the callbacks and require every one to finish before return.
//
// @evidence contracts/testing.md#behavioral-verification An external caller constructs the exported group, queues work and joins it.
// @evidence contracts/testing.md#independent-expectations Serial work starts at the join. A limit of two admits two callbacks before the join. Zero admits all three.
// @evidence contracts/testing.md#distinguishing-cases Three pending callbacks distinguish a bounded group from both serial and unlimited execution.
// @evidence contracts/testing.md#execution-ownership A synctest bubble waits for blocked goroutines without wall-clock thresholds or external processes.
func TestWorkGroupJoinsQueuedFunctions(t *testing.T) {
  for _, policy := range []struct{ limit, before, active int }{
    {1, 0, 1},
    {2, 2, 2},
    {0, 3, 3},
  } {
    synctest.Test(t, func(t *testing.T) {
      var group core.WorkGroup = core.NewWorkGroup(policy.limit)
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
      if before != policy.before || active != policy.active || completed != 3 {
        t.Errorf("limit=%d before=%d active=%d finished=%d", policy.limit, before, active, completed)
      }
    })
  }
}
