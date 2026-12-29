package configevaluations

import (
  "os"
  "path/filepath"
  "sync/atomic"
  "testing"
  "testing/synctest"
)

// TestStoreConcurrentStaleCoalescesToOneLoad verifies that when two goroutines
// simultaneously observe a stale cached entry, only one replacement load runs
// and the second goroutine reuses the newly stored generation instead of
// deleting it and running a redundant second load.
//
//  1. Populate Store with a proven evaluation for one config file (gen 1).
//  2. Modify the config file on disk so gen 1 becomes stale.
//  3. Inside a synctest bubble, pause goroutine B inside its stale check of
//     gen 1 (after releasing s.mu) while goroutine A completes a full fresh
//     load storing gen 2 ("v2").
//  4. Resume goroutine B so it learns gen 1 was stale and loops back to s.mu.
//  5. Require total replacement load invocations to equal exactly 1
//     (deterministic work-count guard) and both callers to observe "v2".
//
// @evidence contracts/testing.md#behavioral-verification Exercises Store.evaluate under deterministic synctest interleaving after a real file edit invalidates a cached entry.
// @evidence contracts/testing.md#independent-expectations Exact load count of 1 and the newly written value "v2" come directly from the single-flight coalescing contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes generation-aware stale tracking (1 load) from boolean checkedStale (2 loads when the second goroutine arrives after the first finishes storing).
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using t.TempDir and testing/synctest with zero subprocesses or real sleeps.
func TestStoreConcurrentStaleCoalescesToOneLoad(t *testing.T) {
  dir := t.TempDir()
  file := filepath.Join(dir, "plugin.config.ts")
  if err := os.WriteFile(file, []byte("export default 1;\n"), 0o600); err != nil {
    t.Fatal(err)
  }

  var store Store
  ev1, err := store.Evaluate(file, dir, func() (Evaluation, error) {
    _, obs, readErr := ReadConfigFile(file)
    obs.Value = "v1"
    return obs, readErr
  })
  if err != nil || ev1.Value != "v1" {
    t.Fatalf("initial load failed: ev=%+v err=%v", ev1, err)
  }

  // Edit the file so generation 1 becomes stale.
  if err := os.WriteFile(file, []byte("export default 2;\n"), 0o600); err != nil {
    t.Fatal(err)
  }

  synctest.Test(t, func(t *testing.T) {
    var loads atomic.Int32
    loadV2 := func() (Evaluation, error) {
      loads.Add(1)
      _, obs, readErr := ReadConfigFile(file)
      obs.Value = "v2"
      return obs, readErr
    }

    bCheckingStale := make(chan struct{})
    releaseB := make(chan struct{})
    doneB := make(chan Evaluation, 1)

    go func() {
      firstCheck := true
      ev, evalErr := store.evaluate(file, dir, loadV2, func(e Evaluation) bool {
        if firstCheck {
          firstCheck = false
          close(bCheckingStale)
          <-releaseB
        }
        return e.Current()
      })
      if evalErr != nil {
        t.Errorf("caller B failed: %v", evalErr)
      }
      doneB <- ev
    }()

    // Wait until caller B has read gen 1 and released s.mu inside isCurrent.
    <-bCheckingStale

    // Caller A now observes stale gen 1, runs loadV2 once, stores gen 2, and returns.
    evA, evalErr := store.Evaluate(file, dir, loadV2)
    if evalErr != nil {
      t.Fatalf("caller A failed: %v", evalErr)
    }

    // Release caller B from its stale check of gen 1.
    close(releaseB)
    evB := <-doneB

    if evA.Value != "v2" || evB.Value != "v2" {
      t.Fatalf("unexpected values: A=%v B=%v", evA.Value, evB.Value)
    }
    if got := loads.Load(); got != 1 {
      t.Fatalf("concurrent stale callers ran %d loads, want 1", got)
    }
  })
}
