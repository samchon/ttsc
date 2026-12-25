package compiler

import (
  "runtime"
  "sync/atomic"
  "testing"
  "testing/synctest"
)

// TestResidentCompilationBoundsSignatureWork verifies that a batch of first
// edits cannot keep an emit active per source (samchon/ttsc#3075).
//
//  1. Block every visit until the scheduler has no more work it can start.
//  2. Count the visits in flight for an empty batch, one file, a large batch
//     and a single-threaded Program.
//  3. Release the visits and require each file to finish once before return.
//
// @evidence contracts/testing.md#behavioral-verification The scheduler used by both signature callers invokes a blocking emit for each index.
// @evidence contracts/testing.md#independent-expectations A parallel batch can fill the available processors and a single-threaded batch can start just one emit.
// @evidence contracts/testing.md#distinguishing-cases More files than processors expose unlimited scheduling. Zero and one exercise the direct path.
// @evidence contracts/testing.md#execution-ownership A synctest bubble and channels control all work without a clock or external process.
func TestResidentCompilationBoundsSignatureWork(t *testing.T) {
  processors := runtime.GOMAXPROCS(0)
  many := processors*3 + 1
  for _, test := range []struct {
    count  int
    single bool
    want   int
  }{
    {0, false, 0},
    {1, false, 1},
    {many, false, processors},
    {many, true, 1},
  } {
    synctest.Test(t, func(t *testing.T) {
      release := make(chan struct{})
      returned := make(chan struct{})
      var started atomic.Int32
      finished := make([]atomic.Int32, test.count)
      go func() {
        forEachSignature(test.count, test.single, func(index int) {
          started.Add(1)
          <-release
          finished[index].Add(1)
        })
        for index := range finished {
          if visits := finished[index].Load(); visits != 1 {
            t.Errorf("file %d finished %d times before return", index, visits)
          }
        }
        close(returned)
      }()
      synctest.Wait()
      active := int(started.Load())
      close(release)
      <-returned
      t.Logf("files=%d single=%v active=%d processors=%d", test.count, test.single, active, processors)
      if active != test.want {
        t.Errorf("concurrent declaration emits = %d, want %d", active, test.want)
      }
    })
  }
}
