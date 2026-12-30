// Package workers divides independent tasks of one request among goroutines.
package workers

import (
  "sync"
  "sync/atomic"
)

// Each calls task once for each index below count, on at most limit goroutines,
// and returns when all calls have ended. With one worker the calls run in order
// in the goroutine of the caller.
//
// A panic of a task reaches the caller with its value, as if the caller had run
// the task itself. No further task starts, and the panic waits for the tasks
// that run, because they still use what the caller's deferred functions release
// (samchon/ttsc#4032).
//
// @evidence contracts/common.md#principled-implementation Go ends the process when a goroutine panics, whatever its starter defers. The panic is therefore recovered in the worker and raised again in the caller.
// @evidence contracts/common.md#clear-and-simple-design The caller chooses the limit, and one loop owns the assignment, the wait and the panic.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A panic is not turned into an error or dropped, and no result is reported from an unfinished run.
// @evidence contracts/common.md#meaningful-documentation The comment states the order of a single worker, what a panic does and why it waits.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The loop asks nothing of the system.
// @evidence contracts/performance.md#efficient-algorithms A worker takes the next index when it is free, so a long task holds up no other one. No more goroutines start than there are tasks.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller owns the results and their reuse.
// @evidence contracts/performance.md#bound-retention-and-release-resources Every goroutine has ended when Each returns or panics.
func Each(limit, count int, task func(index int)) {
  limit = min(limit, count)
  if limit < 2 {
    for index := range count {
      task(index)
    }
    return
  }
  var next atomic.Int64
  var first sync.Once
  var failure any
  work := func() {
    defer func() {
      if fault := recover(); fault != nil {
        first.Do(func() {
          next.Store(int64(count))
          failure = fault
        })
      }
    }()
    for index := next.Add(1) - 1; index < int64(count); index = next.Add(1) - 1 {
      task(int(index))
    }
  }
  var group sync.WaitGroup
  for range limit {
    group.Go(work)
  }
  group.Wait()
  if failure != nil {
    panic(failure)
  }
}
