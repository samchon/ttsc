//go:build !js || !wasm

package linthost

import (
  "errors"
  "slices"
  "sync"
  "testing"
)

// TestCheckServeLoadsSiblingConfigsTogether verifies the configurations of
// sibling packages are loaded beside each other, at most four at once (#2176).
//
// Packages once loaded their configuration one after another, so a workspace
// check waited for the sum of all evaluations.
//
//  1. Load six packages, each of which waits until four have started. Count the
//     loads that are active together and the workers the loader asks for.
//  2. Let a later package fail before an earlier one, and require the earlier
//     package's error with the packages before it.
//  3. Reach the packages in a supplied order, so an early one starts after a
//     later one failed (#2419).
//
// @evidence contracts/testing.md#behavioral-verification Calls the loader every workspace check uses and observes which loads overlap and what it returns.
// @evidence contracts/testing.md#independent-expectations Four is the documented bound. The rendezvous can only complete if four loads are active, and no duration is compared. The requested workers show a higher bound whatever the order in which the loads run.
// @evidence contracts/testing.md#distinguishing-cases More packages than the bound reject a serial and an unbounded loader; the reversed failure order rejects one that reports whichever error came first.
// @evidence contracts/testing.md#execution-ownership Supplied load functions in the test process. The workspace watch E2E case evaluates real sibling configurations.
func TestCheckServeLoadsSiblingConfigsTogether(t *testing.T) {
  packages := func(count int) []*siblingLint {
    lints := make([]*siblingLint, count)
    for i := range lints {
      lints[i] = &siblingLint{}
    }
    return lints
  }

  six := packages(6)
  var mutex sync.Mutex
  together := make(chan struct{})
  active, most, starts, bound := 0, 0, 0, 0
  loaded, err := loadSiblingsTogether(six, func(workers, count int, task func(int)) {
    bound = workers
    runWorkers(workers, count, task)
  }, func(*siblingLint) error {
    mutex.Lock()
    active++
    starts++
    most = max(most, active)
    if starts == 4 {
      close(together)
    }
    mutex.Unlock()
    <-together
    mutex.Lock()
    active--
    mutex.Unlock()
    return nil
  })
  if err != nil || len(loaded) != 6 || starts != 6 || most != 4 || bound != 4 {
    t.Fatalf("loaded %d of 6 with %d starts, up to %d active and %d workers, %v", len(loaded), starts, most, bound, err)
  }

  four := packages(4)
  first, second := errors.New("package one"), errors.New("package three")
  waiting, failed := make(chan struct{}), make(chan struct{})
  loaded, err = loadSiblingsTogether(four, runWorkers, func(lint *siblingLint) error {
    switch lint {
    case four[1]:
      close(waiting)
      <-failed
      return first
    case four[3]:
      <-waiting
      close(failed)
      return second
    }
    return nil
  })
  if !errors.Is(err, first) || len(loaded) != 1 || loaded[0] != four[0] {
    t.Errorf("loaded %d packages with %v, want the first with the error of the second", len(loaded), err)
  }

  // A worker can reach an early package after a later one failed.
  for _, row := range []struct {
    order []int
    asked []int
  }{
    {order: []int{3, 2, 1, 0}, asked: []int{3, 2, 1, 0}},
    {order: []int{1, 3, 2, 0}, asked: []int{1, 0}},
  } {
    var asked []int
    loaded, err = loadSiblingsTogether(four, func(_, _ int, task func(int)) {
      for _, i := range row.order {
        task(i)
      }
    }, func(lint *siblingLint) error {
      i := slices.Index(four, lint)
      asked = append(asked, i)
      return map[int]error{1: first, 3: second}[i]
    })
    if !errors.Is(err, first) || len(loaded) != 1 || !slices.Equal(asked, row.asked) {
      t.Errorf("in the order %v: asked %v, loaded %d packages with %v", row.order, asked, len(loaded), err)
    }
  }
}
