// Package residentmemory returns the memory a resident check host's finished
// answers no longer need to the operating system once the host idles
// (samchon/ttsc#2017).
package residentmemory

import (
  "runtime/debug"
  "sync"
  "time"
)

// IdlePeriod is how long a host waits without a request after its last answer
// before it releases. A watch cycle sends its requests in a burst, so a host
// releases once the burst ends rather than between its requests.
const IdlePeriod = 2 * time.Second

// Releaser returns freed heap memory to the operating system after a resident
// host's answers, once the host has idled for its idle period, off the
// answering goroutine.
//
// A resident host idles between watch cycles with the heap its last check
// grew to. The Go runtime keeps up to twice the live heap, and an idle process
// never allocates, so the garbage of that check stays committed until the
// forced periodic collection, and the scavenger returns its pages only
// gradually after it. A watch over a workspace keeps one host per plugin and
// project, so that garbage added up to more than the machine's memory. The
// live Program stays resident.
//
// A release forces a full collection, which costs a request that arrives
// during it and returns pages the next check faults back in. Waiting for the
// idle period keeps it out of a cycle: a later answer postpones it, and a
// request cancels one that has not started.
//
// @evidence contracts/common.md#principled-implementation A release follows the last written answer once no request arrived for the idle period, when every answer's garbage is unreachable and the host waits for its next cycle; the live Program is kept.
// @evidence contracts/common.md#clear-and-simple-design One type owns the release function, its idle timer, its cancellation and its join, shared by every resident host.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The runtime's own collection and scavenger return memory; no heap limit or collection percentage is guessed for unknown Programs.
// @evidence contracts/common.md#meaningful-documentation Native prose states why idle hosts keep garbage, why a release waits for idleness, what it keeps and the issue.
// @evidence contracts/portability.md#os-neutral-implementation debug.FreeOSMemory returns pages through each platform's runtime allocator; the timer is the runtime's.
// @evidence contracts/performance.md#efficient-algorithms One full collection and scavenge per idle period after a burst of answers; the answering goroutine only resets a timer.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A release is a runtime effect with no result to share; the answers of one burst share one release.
// @evidence contracts/performance.md#bound-retention-and-release-resources At most one release is scheduled per Releaser, a request cancels it before it starts, and Wait joins one that fired.
type Releaser struct {
  release func()
  idle    time.Duration
  mutex   sync.Mutex
  timer   *time.Timer
  // generation names the scheduled release; an answer or a request moves it,
  // so a timer that fired for an earlier one releases nothing.
  generation uint64
  done       sync.WaitGroup
}

// New returns a Releaser that calls release after idle; nil means
// debug.FreeOSMemory.
//
// @evidence contracts/common.md#principled-implementation Hosts take the runtime release and IdlePeriod while tests observe the calls through a supplied function and period.
// @evidence contracts/common.md#clear-and-simple-design Two constructor parameters carry the only injectable effect and its timing.
// @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The constructor stores values and decides nothing.
// @evidence contracts/common.md#meaningful-documentation The nil default is stated.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Storing values performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The Releaser retains only the function and the period.
func New(release func(), idle time.Duration) *Releaser {
  if release == nil {
    release = debug.FreeOSMemory
  }
  return &Releaser{release: release, idle: idle}
}

// AfterAnswer schedules a release for when the host has idled for the idle
// period, replacing one already scheduled; call it once the answer is written.
//
// @evidence contracts/common.md#principled-implementation A release is scheduled only after the caller wrote its answer and starts only when no later answer or request moved it.
// @evidence contracts/common.md#clear-and-simple-design One mutex orders scheduling against cancellation and firing.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Answers of one burst coalesce into one release instead of a collection each.
// @evidence contracts/common.md#meaningful-documentation The call contract is stated.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The release function owns the native effect.
// @evidence contracts/performance.md#efficient-algorithms Constant work on the caller's goroutine.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A release is an effect, not a reusable result.
// @evidence contracts/performance.md#bound-retention-and-release-resources One timer is live at a time and is tracked for Wait.
func (r *Releaser) AfterAnswer() {
  r.mutex.Lock()
  defer r.mutex.Unlock()
  r.cancelLocked()
  generation := r.generation
  r.done.Add(1)
  r.timer = time.AfterFunc(r.idle, func() { r.fire(generation) })
}

// BeforeRequest cancels a scheduled release that has not started; call it
// once a request arrives, before handling it. A release already running
// completes.
//
// @evidence contracts/common.md#principled-implementation A request ends the idleness a release waited for.
// @evidence contracts/common.md#clear-and-simple-design Cancellation shares the scheduling mutex.
// @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Cancelling decides nothing beyond the schedule.
// @evidence contracts/common.md#meaningful-documentation The call contract and a running release's completion are stated.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Stopping a runtime timer performs no native operation.
// @evidence contracts/performance.md#efficient-algorithms Constant work on the caller's goroutine.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
// @evidence contracts/performance.md#bound-retention-and-release-resources A stopped timer releases its Wait share at once.
func (r *Releaser) BeforeRequest() {
  r.mutex.Lock()
  defer r.mutex.Unlock()
  r.cancelLocked()
}

// cancelLocked stops the scheduled release and retires its generation.
func (r *Releaser) cancelLocked() {
  r.generation++
  if r.timer != nil && r.timer.Stop() {
    r.done.Done()
  }
  r.timer = nil
}

// fire runs the release scheduled as generation unless an answer or a request
// moved it since.
func (r *Releaser) fire(generation uint64) {
  defer r.done.Done()
  r.mutex.Lock()
  current := generation == r.generation && r.timer != nil
  if current {
    r.timer = nil
  }
  r.mutex.Unlock()
  if current {
    r.release()
  }
}

// Wait blocks until every release that fired returns and no release is
// scheduled. A host does not call it on exit, where exit returns the memory
// anyway; an owner that must observe a release's completion, such as a test,
// does.
//
// @evidence contracts/common.md#principled-implementation Joining is offered to an owner that needs completion, while a host's exit is never held by a release whose memory the exit returns anyway.
// @evidence contracts/common.md#clear-and-simple-design The wait group counts each scheduled timer until it is stopped or has run.
// @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Joining decides nothing.
// @evidence contracts/common.md#meaningful-documentation The blocking contract is stated.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Joining performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Waiting adds no work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
// @evidence contracts/performance.md#bound-retention-and-release-resources Returning means no timer or release of this Releaser is live.
func (r *Releaser) Wait() {
  r.done.Wait()
}
