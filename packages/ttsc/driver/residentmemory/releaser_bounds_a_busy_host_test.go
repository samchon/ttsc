package residentmemory

import (
  "sync/atomic"
  "testing"
  "testing/synctest"
  "time"
)

// TestReleaserBoundsABusyHost verifies a host that never idles still releases,
// but only when its heap outgrew what the last release left (#2137).
//
// An edit during every cycle cancelled every scheduled release, so the heap
// kept the size of its largest collection for as long as the edits went on.
//
//  1. Answer without an idle period while the heap holds far more than after
//     the last release, and count the releases.
//  2. Repeat with a small heap, and with a large one that does not grow and then
//     shrinks.
//  3. Block a release and answer on: no second one starts, and no answer waits.
//  4. Let the idle period of an answer end beside a running release: the
//     answer's own release follows it.
//
// @evidence contracts/testing.md#behavioral-verification The actual Releaser decides from a supplied heap size and calls a counted release.
// @evidence contracts/testing.md#independent-expectations The counts follow from the bound of eight answers between two releases and the required growth.
// @evidence contracts/testing.md#distinguishing-cases Repeated growth, a small heap, a steady large heap and a running release separate each condition.
// @evidence contracts/testing.md#execution-ownership In-package Go unit in a synctest bubble, so an idle period costs no time; no runtime release runs.
func TestReleaserBoundsABusyHost(t *testing.T) { synctest.Test(t, verifyBusyHost) }

func verifyBusyHost(t *testing.T) {
  const gigabyte = 1 << 30
  var held atomic.Uint64
  busy := func(leaves uint64) (*Releaser, *atomic.Int32) {
    var calls atomic.Int32
    releaser := New(func() {
      calls.Add(1)
      held.Store(leaves)
    }, time.Hour)
    releaser.held = held.Load
    return releaser, &calls
  }
  cycle := func(releaser *Releaser, holds uint64) {
    releaser.BeforeRequest()
    held.Store(holds)
    releaser.AfterAnswer()
    // A release that started ends here, and no idle period does.
    synctest.Wait()
  }

  // Each cycle holds two generations, and a release leaves one.
  growing, calls := busy(2 * gigabyte)
  for range 10 * 8 {
    cycle(growing, 5*gigabyte)
  }
  if got := calls.Load(); got != 10 {
    t.Fatalf("releases over %d busy answers = %d, want 10", 10*8, got)
  }

  // A small heap, and one that holds what its last release left.
  small, calls := busy(0)
  for range 10 * 8 {
    cycle(small, busyGrowth)
  }
  if got := calls.Load(); got != 0 {
    t.Fatalf("releases of a small heap = %d, want 0", got)
  }
  steady, calls := busy(4 * gigabyte)
  for range 10 * 8 {
    cycle(steady, 5*gigabyte)
  }
  if got := calls.Load(); got != 1 {
    t.Fatalf("releases of a heap that stays = %d, want the first only", got)
  }
  // The same host now holds less than its last release left.
  for range 10 * 8 {
    cycle(steady, gigabyte)
  }
  if got := calls.Load(); got != 1 {
    t.Fatalf("releases of a heap that shrank = %d, want the first only", got)
  }

  unblock := make(chan struct{})
  var blocked atomic.Int32
  blocking := New(func() {
    blocked.Add(1)
    <-unblock
  }, time.Hour)
  blocking.held = func() uint64 { return 5 * gigabyte }
  for range 5 * 8 {
    blocking.BeforeRequest()
    blocking.AfterAnswer()
  }
  close(unblock)
  blocking.BeforeRequest()
  blocking.Wait()
  if got := blocked.Load(); got != 1 {
    t.Fatalf("releases beside a running one = %d, want 1", got)
  }

  // The first release runs past the idle period of a later answer.
  finish := make(chan struct{})
  var idle atomic.Int32
  overlapped := New(func() {
    if idle.Add(1) == 1 {
      <-finish
    }
  }, time.Hour)
  for range 2 {
    overlapped.AfterAnswer()
    time.Sleep(time.Hour)
    synctest.Wait()
  }
  if got := idle.Load(); got != 1 {
    t.Fatalf("releases beside a running one = %d, want 1", got)
  }
  close(finish)
  overlapped.Wait()
  if got := idle.Load(); got != 2 {
    t.Fatalf("releases after an answer beside a running release = %d, want 2", got)
  }
  if heldHeap() == 0 {
    t.Fatal("the runtime reports no held heap")
  }
}
