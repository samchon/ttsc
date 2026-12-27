// Package residentmemory returns the memory a resident host's finished
// answers no longer need to the operating system once the host idles
// (samchon/ttsc#2017), and between the answers of a host that never idles
// (samchon/ttsc#2137).
package residentmemory

import (
  "runtime/debug"
  "runtime/metrics"
  "sync"
  "time"
)

// IdlePeriod is how long a host waits without a request after its last answer
// before it releases. A watch cycle sends its requests in a burst, so a host
// releases once the burst ends rather than between its requests.
const IdlePeriod = 2 * time.Second

// busyAnswers is how many answers without an idle period lead to a release, if
// the heap grew enough since the last one. A collection costs about as much as
// marking the live Program once, so it is spread over several answers.
const busyAnswers = 8

// busyGrowth is the smallest growth of the held heap worth a release between
// two answers. A host below it returns its memory when it idles.
const busyGrowth = 256 << 20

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
// Under edits that arrive during every cycle no idle period passes. The heap
// then keeps the size the largest recent collection allowed, which counts two
// Program generations if it ran during a check. So after several answers a
// release also runs without idleness, once the memory the heap holds has grown
// by half since the last release. It runs beside the next request.
//
// A host that can discard work between answers may ask for an earlier
// collection with AfterAnswerWithCollection. It shares the release worker
// because returning pages already includes a collection (#3475).
//
// @evidence contracts/common.md#principled-implementation A release follows a written answer, when every answer's garbage is unreachable: after the idle period, or without one once the held heap outgrew what the last release left; the live Program is kept.
// @evidence contracts/common.md#clear-and-simple-design One type owns the release function, its idle timer, its cancellation and its join, shared by every resident host.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The runtime's own collection and scavenger return memory; no heap limit or collection percentage is guessed for unknown Programs.
// @evidence contracts/common.md#meaningful-documentation Native prose states why idle hosts keep garbage, why a release waits for idleness, what it keeps and the issue.
// @evidence contracts/portability.md#os-neutral-implementation debug.FreeOSMemory returns pages through each platform's runtime allocator; the timer is the runtime's.
// @evidence contracts/performance.md#efficient-algorithms Each idle period can trigger one collection and scavenge. A busy host returns pages only after several answers and measured growth. The caller controls the cost of preparing earlier collections.
// @evidence contracts/performance.md#reuse-equivalent-work Answers share one idle release. An active collection or a due release subsumes a request for early collection.
// @evidence contracts/performance.md#bound-retention-and-release-resources One worker collects or returns pages. One idle deadline can be pending. Wait joins both.
type Releaser struct {
  release func()
  idle    time.Duration
  mutex   sync.Mutex
  timer   *time.Timer
  // generation names the scheduled release; an answer or a request moves it,
  // so a timer that fired for an earlier one releases nothing.
  generation uint64
  done       sync.WaitGroup

  // held reads the heap memory the process holds, live or not.
  held func() uint64
  // answers counts answers since the last release started. baseline is what
  // the last completed release left. releasing covers both kinds of work.
  answers   int
  baseline  uint64
  releasing bool
  // expired means the latest answer's idle period ended during a release.
  expired bool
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
  return &Releaser{release: release, idle: idle, held: heldHeap}
}

// heldHeap reads the heap memory that is not returned to the operating system.
func heldHeap() uint64 {
  samples := []metrics.Sample{
    {Name: "/memory/classes/heap/objects:bytes"},
    {Name: "/memory/classes/heap/unused:bytes"},
    {Name: "/memory/classes/heap/free:bytes"},
  }
  metrics.Read(samples)
  var held uint64
  for _, sample := range samples {
    if sample.Value.Kind() == metrics.KindUint64 {
      held += sample.Value.Uint64()
    }
  }
  return held
}

// AfterAnswer schedules a release for when the host has idled for the idle
// period, replacing one already scheduled; call it once the answer is written.
// After several answers without a release it starts one at once, on its own
// goroutine, if the heap holds much more than the last release left.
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
  r.AfterAnswerWithCollection(nil)
}

// AfterAnswerWithCollection acts like AfterAnswer and also accepts an
// optional early collection. When no collection or release is in progress
// or due, prepare runs synchronously under the scheduling lock. It can
// drop references and return a collector to run in the background, or
// return nil. It must not call back into the Releaser.
//
// An early collection leaves the count toward the next busy release
// and the idle deadline of this answer intact.
//
// @evidence contracts/common.md#principled-implementation The worker is claimed before launch and retired under the same lock. Preparation sees the previous worker's completed observations. A due release already collects.
// @evidence contracts/common.md#clear-and-simple-design The caller decides what to drop and when a collection is useful. The Releaser orders both effects with its own releases.
// @evidence contracts/common.md#prohibited-implementation-shortcuts All answers follow the same scheduling and cancellation rules.
// @evidence contracts/common.md#meaningful-documentation The comment describes the lock, callback order, optional result and effect on deadlines.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The caller supplies the collector.
// @evidence contracts/performance.md#efficient-algorithms Scheduling takes constant work plus preparation. The caller never joins the background worker.
// @evidence contracts/performance.md#reuse-equivalent-work No preparation or second collection runs alongside a collection or release. A later idle deadline still returns pages.
// @evidence contracts/performance.md#bound-retention-and-release-resources Wait counts the worker and the cancellable idle timer separately. An expired deadline passes to the worker without a queue.
func (r *Releaser) AfterAnswerWithCollection(prepare func() func()) {
  r.mutex.Lock()
  defer r.mutex.Unlock()
  r.cancelLocked()
  r.answers++
  if !r.releasing {
    if r.answers >= busyAnswers && r.outgrownLocked() {
      r.beginLocked()
      r.done.Go(func() { r.run(nil) })
      return
    }
    if prepare != nil {
      if collect := prepare(); collect != nil {
        r.releasing = true
        r.done.Go(func() { r.run(collect) })
      }
    }
  }
  generation := r.generation
  r.done.Add(1)
  r.timer = time.AfterFunc(r.idle, func() { r.fire(generation) })
}

// outgrownLocked reports whether the held heap grew by half, and by enough to
// matter, since the last release.
func (r *Releaser) outgrownLocked() bool {
  held := r.held()
  return held > r.baseline && held-r.baseline > max(busyGrowth, r.baseline/2)
}

// beginLocked claims the release and starts the next count together. Answers
// that arrive while the collector runs can leave garbage it has already
// passed, so they count toward the next busy check (samchon/ttsc#3084).
func (r *Releaser) beginLocked() {
  r.timer, r.answers, r.releasing = nil, 0, true
}

// run returns pages unless the caller supplied a collection alone. Only
// returning pages renews the held heap baseline. If the idle period expired
// during either operation, the same worker returns pages unless a request
// or another answer cancelled the deadline (#3214, #3475).
func (r *Releaser) run(collect func()) {
  for {
    var held uint64
    if collect == nil {
      r.release()
      held = r.held()
    } else {
      collect()
    }
    r.mutex.Lock()
    if collect == nil {
      r.baseline = held
    }
    if !r.expired {
      r.releasing = false
      r.mutex.Unlock()
      return
    }
    r.expired = false
    r.beginLocked()
    r.mutex.Unlock()
    collect = nil
  }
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
  r.expired = false
  if r.timer != nil && r.timer.Stop() {
    r.done.Done()
  }
  r.timer = nil
}

// fire runs the latest scheduled release or hands its elapsed deadline to
// the worker already running. Its Wait share covers both calls.
func (r *Releaser) fire(generation uint64) {
  defer r.done.Done()
  r.mutex.Lock()
  if generation != r.generation || r.timer == nil {
    r.mutex.Unlock()
    return
  }
  if r.releasing {
    r.timer, r.expired = nil, true
    r.mutex.Unlock()
    return
  }
  r.beginLocked()
  r.mutex.Unlock()
  r.run(nil)
}

// Wait blocks until every collection and release returns and no release is
// scheduled. A host does not call it on exit, where exit returns the memory
// anyway; an owner that must observe a release's completion, such as a test,
// does.
//
// @evidence contracts/common.md#principled-implementation Joining is offered to an owner that needs completion, while a host's exit is never held by a release whose memory the exit returns anyway.
// @evidence contracts/common.md#clear-and-simple-design The wait group counts each worker and each timer until it is stopped or has run.
// @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Joining decides nothing.
// @evidence contracts/common.md#meaningful-documentation The blocking contract is stated.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Joining performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Waiting adds no work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
// @evidence contracts/performance.md#bound-retention-and-release-resources Returning means no timer or worker of this Releaser is live.
func (r *Releaser) Wait() {
  r.done.Wait()
}
