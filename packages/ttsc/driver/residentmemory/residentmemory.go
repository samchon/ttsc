// Package residentmemory returns the memory a resident check host's finished
// answer no longer needs to the operating system (samchon/ttsc#2017).
package residentmemory

import (
  "runtime/debug"
  "sync"
  "sync/atomic"
)

// Releaser returns freed heap memory to the operating system after each
// answer of a resident host, off the answering goroutine.
//
// A resident host idles between watch cycles with the heap its last check
// grew to. The Go runtime keeps up to twice the live heap, and an idle process
// never allocates, so the garbage of that check stays committed until the
// forced periodic collection, and its pages stay mapped after it. A watch over
// a workspace keeps one host per plugin and project, so that garbage added up
// to more than the machine's memory. The live Program stays resident.
//
// The zero value releases through debug.FreeOSMemory.
//
// @evidence contracts/common.md#principled-implementation A release follows a written answer, when the request's garbage is unreachable and the host waits for its next request; the live Program is untouched.
// @evidence contracts/common.md#clear-and-simple-design One type owns the release function, its single-flight state and its join, shared by every resident host.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The runtime's own collection and scavenger return memory; no heap limit or collection percentage is guessed for unknown Programs.
// @evidence contracts/common.md#meaningful-documentation Native prose states why idle hosts keep garbage, what a release keeps and the issue.
// @evidence contracts/portability.md#os-neutral-implementation debug.FreeOSMemory returns pages through each platform's runtime allocator.
// @evidence contracts/performance.md#efficient-algorithms One full collection and scavenge per answer, skipped while another is running; the answering goroutine never waits for it.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A release is a runtime effect with no result to share; a running release absorbs the requests that arrive during it.
// @evidence contracts/performance.md#bound-retention-and-release-resources At most one release goroutine is live per Releaser. A host exits without joining it, since exit returns all memory and the launcher allows one second after EOF; Wait serves an owner that must observe completion.
type Releaser struct {
  release func()
  running atomic.Bool
  done    sync.WaitGroup
}

// New returns a Releaser that calls release; nil means debug.FreeOSMemory.
//
// @evidence contracts/common.md#principled-implementation Hosts take the runtime release while tests observe the call order through a supplied function.
// @evidence contracts/common.md#clear-and-simple-design A single constructor parameter carries the only injectable effect.
// @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The constructor stores a function and decides nothing.
// @evidence contracts/common.md#meaningful-documentation The nil default is stated.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Storing a function performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The Releaser retains only the function.
func New(release func()) *Releaser {
  if release == nil {
    release = debug.FreeOSMemory
  }
  return &Releaser{release: release}
}

// AfterAnswer starts a release unless one is already running; call it once the
// answer is written.
//
// @evidence contracts/common.md#principled-implementation A release starts only after the caller wrote its answer, and a running one already covers the garbage of answers it overlaps.
// @evidence contracts/common.md#clear-and-simple-design One compare-and-swap decides whether to start, and the goroutine clears it when the release returns.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Overlapping answers skip a release instead of queueing collections.
// @evidence contracts/common.md#meaningful-documentation The call contract is stated.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The release function owns the native effect.
// @evidence contracts/performance.md#efficient-algorithms Constant work on the caller's goroutine.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A release is an effect, not a reusable result.
// @evidence contracts/performance.md#bound-retention-and-release-resources At most one goroutine runs at a time and is tracked for Wait.
func (r *Releaser) AfterAnswer() {
  if !r.running.CompareAndSwap(false, true) {
    return
  }
  r.done.Add(1)
  go func() {
    defer r.done.Done()
    defer r.running.Store(false)
    if r.release == nil {
      debug.FreeOSMemory()
      return
    }
    r.release()
  }()
}

// Wait blocks until a started release returns. A host does not call it on
// exit, where a running release only delays the exit; an owner that must
// observe a release's completion, such as a test, does.
//
// @evidence contracts/common.md#principled-implementation Joining is offered to an owner that needs completion, while a host's exit is never held by a release whose memory the exit returns anyway.
// @evidence contracts/common.md#clear-and-simple-design The wait group joins the one goroutine AfterAnswer starts.
// @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Joining decides nothing.
// @evidence contracts/common.md#meaningful-documentation The blocking contract is stated.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Joining a goroutine performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Waiting adds no work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
// @evidence contracts/performance.md#bound-retention-and-release-resources Returning means no release goroutine of this Releaser is live.
func (r *Releaser) Wait() {
  r.done.Wait()
}
