//go:build !js || !wasm

package linthost

import (
  "errors"
  "sync"
  "testing"
)

// TestCheckServeLoadsSiblingConfigsTogether verifies the configurations of
// sibling packages are loaded beside each other, at most four at once (#2176).
//
// Packages once loaded their configuration one after another, so a workspace
// check waited for the sum of all evaluations.
//
//  1. Load six packages, each of which waits until four have started, and count
//     the loads that are active together.
//  2. Let a later package fail before an earlier one, and require the earlier
//     package's error with the packages before it.
//
// @evidence contracts/testing.md#behavioral-verification Calls the loader every workspace check uses and observes which loads overlap and what it returns.
// @evidence contracts/testing.md#independent-expectations Four is the documented bound. The rendezvous can only complete if four loads are active, and no duration is compared.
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
  active, most, starts := 0, 0, 0
  loaded, err := loadSiblingsTogether(six, func(*siblingLint) error {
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
  if err != nil || len(loaded) != 6 || starts != 6 || most != 4 {
    t.Fatalf("loaded %d of 6 with %d starts and up to %d active, %v", len(loaded), starts, most, err)
  }

  four := packages(4)
  first, second := errors.New("package one"), errors.New("package three")
  waiting, failed := make(chan struct{}), make(chan struct{})
  loaded, err = loadSiblingsTogether(four, func(lint *siblingLint) error {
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
    t.Fatalf("loaded %d packages with %v, want the first with the error of the second", len(loaded), err)
  }
}
