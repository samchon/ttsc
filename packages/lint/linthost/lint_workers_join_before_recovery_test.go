package linthost

import (
  "runtime"
  "sync/atomic"
  "testing"
  "testing/synctest"
)

// TestLintWorkersJoinBeforeRecovery verifies that the caller receives a
// worker panic only after the other worker leaves its task (#3223).
//
//  1. Run one failing task serially and beside a blocked peer.
//  2. Observe recovery before and after releasing the peer.
//  3. Repeat for graph blocks and check a later run with a partial block.
//
// @evidence contracts/testing.md#behavioral-verification Both production schedulers dispatch callbacks that panic outside rule quarantine.
// @evidence contracts/testing.md#independent-expectations A blocked worker still owns the request. Recovery must preserve the original value and observe all started callbacks finished.
// @evidence contracts/testing.md#distinguishing-cases An unjoined panic escapes the request or reaches its caller while a peer is blocked. A forgotten stop flag lets that peer take the pending task.
// @evidence contracts/testing.md#execution-ownership The test owns the virtual scheduler, channels, counters and in-memory Program. No process or timer participates.
func TestLintWorkersJoinBeforeRecovery(t *testing.T) {
  const fault = "lint worker interrupted"
  run := func(label string, parallel bool, dispatch func(func(int))) {
    t.Helper()
    synctest.Test(t, func(t *testing.T) {
      fail, release := make(chan struct{}), make(chan struct{})
      var started, finished atomic.Int32
      outcome := make(chan any, 1)
      go func() {
        defer func() { outcome <- recover() }()
        dispatch(func(i int) {
          started.Add(1)
          defer finished.Add(1)
          if i == 0 {
            <-fail
            panic(fault)
          }
          <-release
        })
      }()
      synctest.Wait()
      close(fail)
      synctest.Wait()
      want := int32(1)
      if parallel {
        want = 2
        if len(outcome) != 0 {
          t.Errorf("%s: caller recovered while peer was active", label)
        }
      }
      close(release)
      got := <-outcome
      if got != fault || started.Load() != want || finished.Load() != want {
        t.Errorf("%s: panic=%v started=%d finished=%d, want original panic and %d tasks", label, got, started.Load(), finished.Load(), want)
      }
    })
  }
  run("serial", false, func(task func(int)) { runWorkers(1, 3, task) })
  run("parallel", true, func(task func(int)) { runWorkers(2, 3, task) })

  p, diagnostics, err := loadMemoryProgram(t, memoryProjectRoot(t), map[string]string{
    "tsconfig.json": `{"compilerOptions":{"types":[],"noLib":true},"files":["main.ts"]}`,
    "main.ts":       "export const value = 1;",
  }, loadProgramOptions{forceNoEmit: true})
  if err != nil || len(diagnostics) != 0 || p == nil {
    t.Fatalf("load: %v %+v", err, diagnostics)
  }
  defer p.close()
  indices := make([]int, 129)
  for i := range indices {
    indices[i] = i
  }
  run("graph", runtime.GOMAXPROCS(0) > 1 && !p.tsProgram.SingleThreaded(), func(task func(int)) {
    parallelEach(p.tsProgram, indices[:65], task)
  })
  visits := make([]atomic.Int32, len(indices))
  parallelEach(p.tsProgram, indices, func(i int) { visits[i].Add(1) })
  for i := range visits {
    if got := visits[i].Load(); got != 1 {
      t.Errorf("index %d visited %d times after recovery", i, got)
    }
  }
}
