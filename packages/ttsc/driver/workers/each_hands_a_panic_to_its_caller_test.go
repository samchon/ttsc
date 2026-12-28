package workers

import (
  "sync/atomic"
  "testing"
  "testing/synctest"
)

// TestEachHandsAPanicToItsCaller verifies that every task runs once, and that a
// panic of one reaches the caller after the others have ended.
//
// A panic that stays in its goroutine ends a resident host before it closes its
// Program. One that reaches the caller early lets the caller release what the
// other workers still use (samchon/ttsc#4032).
//
//  1. Run no task, one task and several, with fewer, as many and more workers.
//     Require one call for each index, and no more goroutines than allowed.
//  2. Let the first of three tasks panic, alone and beside a blocked one. Require
//     that the caller waits for the blocked one, gets the value of the panic and
//     that the third task never starts.
//
// @evidence contracts/testing.md#behavioral-verification The production loop runs tasks that count, block and panic, and the caller recovers.
// @evidence contracts/testing.md#independent-expectations The number of calls follows from the count, and the value of the panic is a literal.
// @evidence contracts/testing.md#distinguishing-cases A loop that recovers nothing ends the test process. One that does not join answers while the peer is blocked, and one that does not stop starts the third task.
// @evidence contracts/testing.md#execution-ownership The goroutines run in a bubble of testing/synctest, which has its own scheduler and clock. No process starts.
func TestEachHandsAPanicToItsCaller(t *testing.T) {
  for _, run := range []struct{ limit, count, together int }{
    {4, 0, 0}, {0, 3, 1}, {1, 3, 1}, {2, 5, 2}, {3, 3, 3}, {8, 2, 2},
  } {
    synctest.Test(t, func(t *testing.T) {
      calls := make([]atomic.Int32, run.count)
      var running atomic.Int32
      release, ended := make(chan struct{}), make(chan struct{})
      go func() {
        defer close(ended)
        Each(run.limit, run.count, func(index int) {
          running.Add(1)
          <-release
          calls[index].Add(1)
        })
      }()
      // Every worker waits in its first task now.
      synctest.Wait()
      if got := int(running.Load()); got != run.together {
        t.Errorf("%d tasks run together with a limit of %d for %d, want %d", got, run.limit, run.count, run.together)
      }
      close(release)
      <-ended
      for index := range calls {
        if got := calls[index].Load(); got != 1 {
          t.Errorf("task %d of %d ran %d times with a limit of %d", index, run.count, got, run.limit)
        }
      }
    })
  }

  const fault = "a task failed"
  for _, limit := range []int{1, 2} {
    synctest.Test(t, func(t *testing.T) {
      fail, release := make(chan struct{}), make(chan struct{})
      var started, finished atomic.Int32
      outcome := make(chan any, 1)
      go func() {
        defer func() { outcome <- recover() }()
        Each(limit, 3, func(index int) {
          started.Add(1)
          defer finished.Add(1)
          if index == 0 {
            <-fail
            panic(fault)
          }
          <-release
        })
      }()
      synctest.Wait()
      close(fail)
      synctest.Wait()
      if limit > 1 && len(outcome) != 0 {
        t.Error("the caller got the panic while another task was running")
      }
      close(release)
      if got := <-outcome; got != fault || int(started.Load()) != limit || int(finished.Load()) != limit {
        t.Errorf("limit %d: the caller got %v after %d of %d started tasks, want %q and %d", limit, got, finished.Load(), started.Load(), fault, limit)
      }
    })
  }
}
