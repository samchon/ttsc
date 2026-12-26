package compiler

import (
  "runtime"
  "sync/atomic"
  "testing"
  "testing/synctest"
)

// TestResidentCompilationJoinsFailedSignatures verifies that a declaration
// panic reaches the caller after the last in-flight emit leaves (#3215).
//
//  1. Block a full set of emitters and leave at least one file pending.
//  2. Let every active emitter panic with the same value.
//  3. Count completed callbacks at recovery and run another batch.
//
// @evidence contracts/testing.md#behavioral-verification The real signature scheduler invokes a failing callback and a later successful one.
// @evidence contracts/testing.md#independent-expectations A serial batch starts one callback. Parallel work fills the processor budget. All active callbacks must exit before recovery.
// @evidence contracts/testing.md#distinguishing-cases Every active callback fails, so on parallel hosts a worker fails even when the caller also claimed a file. Suppression loses the panic value.
// @evidence contracts/testing.md#execution-ownership A virtual scheduler, a channel and local counters own the work. No compiler command or project is needed.
func TestResidentCompilationJoinsFailedSignatures(t *testing.T) {
  for _, single := range []bool{false, true} {
    synctest.Test(t, func(t *testing.T) {
      workers := runtime.GOMAXPROCS(0)
      if single {
        workers = 1
      }
      release := make(chan struct{})
      var started, finished atomic.Int32
      type result struct {
        fault any
        done  int32
      }
      recovered := make(chan result, 1)
      go func() {
        defer func() { recovered <- result{recover(), finished.Load()} }()
        forEachSignature(workers+1, single, func(int) {
          started.Add(1)
          defer finished.Add(1)
          <-release
          panic("declaration emit interrupted")
        })
      }()
      synctest.Wait()
      active := int(started.Load())
      close(release)
      got := <-recovered
      if active != workers || int(got.done) != workers || got.fault != "declaration emit interrupted" {
        t.Errorf("single=%v active=%d finished=%d fault=%v, want %d active and finished", single, active, got.done, got.fault, workers)
      }
      var retry atomic.Int32
      forEachSignature(3, single, func(int) { retry.Add(1) })
      if retry.Load() != 3 {
        t.Error("an interrupted batch prevented a later emit")
      }
    })
  }
}
