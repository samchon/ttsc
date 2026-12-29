//go:build windows

package watchhelper

import (
  "slices"
  "testing"
)

// TestWindowsOrderedIDsAndRetireCleansRegistrations verifies deterministic
// sorted subscriber fanout and stale registration cleanup on retire.
//
//  1. Populate a windowsDirectoryWatch with subscribers in descending order
//     and require orderedIDs() to return ascending order.
//  2. Retire the watch on a windowsBroker and require all subscriber keys for
//     that watch to be removed from h.registrations.
//
// @evidence contracts/testing.md#behavioral-verification Exercises orderedIDs and retire directly on windowsBroker and windowsDirectoryWatch state.
// @evidence contracts/testing.md#independent-expectations Subscriber IDs must be strictly ascending regardless of map iteration order and retired watch keys must not linger in h.registrations.
// @evidence contracts/testing.md#distinguishing-cases Tests multiple subscribers sharing one watch and checks both ordered slice reuse and complete registration cleanup.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test on Windows with no child processes or real directory watches.
func TestWindowsOrderedIDsAndRetireCleansRegistrations(t *testing.T) {
  watch := &windowsDirectoryWatch{
    location:    windowsWatchLocation{Directory: `C:\demo`, Recursive: false},
    subscribers: map[int64]bool{30: true, 10: false, 20: true},
  }
  want := []int64{10, 20, 30}
  for range 8 {
    watch.ordered = nil
    if got := watch.orderedIDs(); !slices.Equal(got, want) {
      t.Fatalf("orderedIDs() = %v, want %v", got, want)
    }
  }

  const key uintptr = 7
  broker := &windowsBroker{
    watches:   map[uintptr]*windowsDirectoryWatch{key: watch},
    locations: map[windowsWatchLocation]uintptr{watch.location: key},
    registrations: map[int64]map[uintptr]struct{}{
      10: {key: {}},
      20: {key: {}, 99: {}},
      30: {key: {}},
    },
  }
  broker.retire(key, watch)
  if _, still := broker.registrations[10]; still {
    t.Fatal("registration 10 was not cleaned up on retire")
  }
  if _, still := broker.registrations[30]; still {
    t.Fatal("registration 30 was not cleaned up on retire")
  }
  if remaining := broker.registrations[20]; len(remaining) != 1 {
    t.Fatalf("registration 20 should retain only unrelated key 99, got %v", remaining)
  }
}
