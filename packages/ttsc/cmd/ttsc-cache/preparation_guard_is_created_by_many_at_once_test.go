package main

import (
  "errors"
  "fmt"
  "os"
  "sync"
  "testing"
)

// TestPreparationGuardIsCreatedByManyAtOnce verifies that preparations which
// create one guard at the same moment agree on a single holder, and that every
// other one learns that it is held instead of failing.
//
//  1. Let several preparations ask for one new guard together, for many names.
//  2. Require one holder per name while it keeps the guard, and the held answer for
//     the others.
//
// @evidence contracts/testing.md#behavioral-verification Calls the production guard from concurrent goroutines over one real store and classifies every answer.
// @evidence contracts/testing.md#independent-expectations An exclusive guard has exactly one holder, whichever goroutine wins.
// @evidence contracts/testing.md#distinguishing-cases Every name is new, so the creation itself is contended; TestPreparationGuardEndsWithItsHolder covers a guard that exists.
// @evidence contracts/testing.md#execution-ownership The test owns one temporary root, joins its goroutines and closes every guard; no elapsed time decides a result.
func TestPreparationGuardIsCreatedByManyAtOnce(t *testing.T) {
  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  const contenders = 8
  for round := range 200 {
    name := fmt.Sprintf("pack-%d", round)
    start := make(chan struct{})
    files := make([]*os.File, contenders)
    errs := make([]error, contenders)
    var group sync.WaitGroup
    for index := range contenders {
      group.Add(1)
      go func() {
        defer group.Done()
        <-start
        files[index], errs[index] = holdPreparation(store, name)
      }()
    }
    close(start)
    group.Wait()
    holders := 0
    for index, file := range files {
      if file != nil {
        holders++
        file.Close()
      } else if !errors.Is(errs[index], errPreparationHeld) {
        t.Errorf("%s: a contender failed: %v", name, errs[index])
      }
    }
    if holders != 1 {
      t.Fatalf("%s: %d preparations hold the guard", name, holders)
    }
  }
}
