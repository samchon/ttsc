package configevaluations

import (
  "os"
  "path/filepath"
  "sync/atomic"
  "testing"
  "testing/synctest"
)

// TestStoreCoalescesConcurrentlyBoundsRetentionAndHandlesENOTDIR verifies that
// Store does not serialize unrelated config loads behind a global mutex,
// coalesces concurrent loads of the same key, enforces a retention bound with
// explicit Clear release, and treats ENOTDIR consistently with missing files.
//
//  1. Inside a synctest bubble, block one config evaluation in load and require
//     an unrelated config evaluation to finish without waiting for it.
//  2. Inside a synctest bubble, run two concurrent evaluations for the same key
//     and require load to execute exactly once (work-count guard).
//  3. Fill a Store beyond maxStoreEntries and verify bounded entry count and
//     Clear() release.
//  4. Verify ReadConfigFile below a regular file records observed-missing
//     proof (nil hash and realpath) matching HostInputMatches.
//
// @evidence contracts/testing.md#behavioral-verification Exercises Store.Evaluate concurrency, coalescing, eviction, Clear and ReadConfigFile on real temporary files and synctest goroutines.
// @evidence contracts/testing.md#independent-expectations Work counts (1 load for coalesced identical requests, 0 blocking for distinct keys), bounded map size and nil observed-missing witnesses come directly from the store contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes concurrent distinct keys from concurrent identical keys, bounded overflow from Clear, and ENOTDIR absence from unreadable files.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test using t.TempDir and testing/synctest with no child processes or real sleeps.
func TestStoreCoalescesConcurrentlyBoundsRetentionAndHandlesENOTDIR(t *testing.T) {
  t.Run("distinct keys evaluate concurrently without global lock contention", func(t *testing.T) {
    dir := t.TempDir()
    fileA := filepath.Join(dir, "a.config.ts")
    fileB := filepath.Join(dir, "b.config.ts")
    for _, f := range []string{fileA, fileB} {
      if err := os.WriteFile(f, []byte("export default {};\n"), 0o600); err != nil {
        t.Fatal(err)
      }
    }
    synctest.Test(t, func(t *testing.T) {
      var store Store
      enteredA := make(chan struct{})
      releaseA := make(chan struct{})
      doneA := make(chan error, 1)
      doneB := make(chan error, 1)

      go func() {
        _, err := store.Evaluate(fileA, dir, func() (Evaluation, error) {
          close(enteredA)
          <-releaseA
          _, obs, readErr := ReadConfigFile(fileA)
          obs.Value = "A"
          return obs, readErr
        })
        doneA <- err
      }()

      <-enteredA

      go func() {
        _, err := store.Evaluate(fileB, dir, func() (Evaluation, error) {
          _, obs, readErr := ReadConfigFile(fileB)
          obs.Value = "B"
          return obs, readErr
        })
        doneB <- err
      }()

      synctest.Wait()
      select {
      case err := <-doneB:
        if err != nil {
          t.Fatalf("unrelated key B failed: %v", err)
        }
      default:
        close(releaseA)
        <-doneA
        t.Fatal("unrelated key B was blocked while key A held Store lock during load")
      }
      close(releaseA)
      if err := <-doneA; err != nil {
        t.Fatalf("key A failed: %v", err)
      }
    })
  })

  t.Run("concurrent identical keys coalesce to one load", func(t *testing.T) {
    dir := t.TempDir()
    fileA := filepath.Join(dir, "shared.config.ts")
    if err := os.WriteFile(fileA, []byte("export default {};\n"), 0o600); err != nil {
      t.Fatal(err)
    }
    synctest.Test(t, func(t *testing.T) {
      var store Store
      var calls atomic.Int32
      entered := make(chan struct{})
      release := make(chan struct{})
      results := make(chan any, 2)

      run := func() {
        ev, err := store.Evaluate(fileA, dir, func() (Evaluation, error) {
          if calls.Add(1) == 1 {
            close(entered)
            <-release
          }
          _, obs, readErr := ReadConfigFile(fileA)
          obs.Value = "shared"
          return obs, readErr
        })
        if err != nil {
          t.Errorf("Evaluate failed: %v", err)
        }
        results <- ev.Value
      }

      go run()
      <-entered
      go run()
      synctest.Wait()
      close(release)
      synctest.Wait()

      if got := calls.Load(); got != 1 {
        t.Fatalf("load ran %d times for concurrent identical key, want 1", got)
      }
      for range 2 {
        if v := <-results; v != "shared" {
          t.Fatalf("got value %v, want shared", v)
        }
      }
    })
  })

  t.Run("ENOTDIR path records observed missing proof", func(t *testing.T) {
    dir := t.TempDir()
    leaf := filepath.Join(dir, "regular-file")
    if err := os.WriteFile(leaf, []byte("x"), 0o600); err != nil {
      t.Fatal(err)
    }
    below := filepath.Join(leaf, "config.json")
    body, observed, err := ReadConfigFile(below)
    if err == nil || body != nil {
      t.Fatalf("expected error reading below regular file, got body=%q err=%v", body, err)
    }
    if !observed.Proven() || observed.Hashes[below] != nil || observed.Realpaths[below] != nil {
      t.Fatalf("expected observed-missing proof for ENOTDIR path, got %+v", observed)
    }
    if !HostInputMatches(below, observed.Hashes[below], observed.Realpaths[below]) {
      t.Fatalf("HostInputMatches disagreed with ReadConfigFile missing proof for %q", below)
    }
  })

  t.Run("bounded retention and Clear", func(t *testing.T) {
    dir := t.TempDir()
    file := filepath.Join(dir, "bound.config.json")
    if err := os.WriteFile(file, []byte("{}"), 0o600); err != nil {
      t.Fatal(err)
    }
    var store Store
    for i := range maxStoreEntries + 25 {
      root := filepath.Join(dir, "r", string(rune('a'+(i%26))), filepath.Base(dir)+"-"+string(rune('0'+(i/26))))
      _, err := store.Evaluate(file, root, func() (Evaluation, error) {
        _, obs, readErr := ReadConfigFile(file)
        obs.Value = i
        return obs, readErr
      })
      if err != nil {
        t.Fatalf("Evaluate(%d) failed: %v", i, err)
      }
    }
    if got := len(store.entries); got > maxStoreEntries {
      t.Fatalf("Store retained %d entries, exceeds maxStoreEntries %d", got, maxStoreEntries)
    }
    store.Clear()
    if got := len(store.entries); got != 0 {
      t.Fatalf("Store retained %d entries after Clear", got)
    }
    (*Store)(nil).Clear()
  })

  t.Run("nil store, cache hit, stale reload, different env coalescing, and non-regular or mismatched inputs", func(t *testing.T) {
    dir := t.TempDir()
    file := filepath.Join(dir, "cfg.json")
    if err := os.WriteFile(file, []byte(`{"v":1}`), 0o600); err != nil {
      t.Fatal(err)
    }
    // Nil Store passes through directly without caching.
    var nilCalls int
    ev, err := (*Store)(nil).Evaluate(file, dir, func() (Evaluation, error) {
      nilCalls++
      _, obs, readErr := ReadConfigFile(file)
      obs.Value = "nil-store"
      return obs, readErr
    })
    if err != nil || nilCalls != 1 || ev.Value != "nil-store" {
      t.Fatalf("nil Store Evaluate = (%+v, %v), calls=%d", ev, err, nilCalls)
    }

    // Cache hit reuses proven evaluation, then editing file triggers stale reload.
    var store Store
    loads := 0
    load := func() (Evaluation, error) {
      loads++
      body, obs, readErr := ReadConfigFile(file)
      obs.Value = string(body)
      return obs, readErr
    }
    first, err := store.Evaluate(file, dir, load)
    if err != nil || loads != 1 || first.Value != `{"v":1}` {
      t.Fatalf("first Evaluate = (%+v, %v), loads=%d", first, err, loads)
    }
    second, err := store.Evaluate(file, dir, load)
    if err != nil || loads != 1 || second.Value != `{"v":1}` {
      t.Fatalf("cached Evaluate = (%+v, %v), loads=%d", second, err, loads)
    }
    if err := os.WriteFile(file, []byte(`{"v":2}`), 0o600); err != nil {
      t.Fatal(err)
    }
    third, err := store.Evaluate(file, dir, load)
    if err != nil || loads != 2 || third.Value != `{"v":2}` {
      t.Fatalf("reloaded Evaluate = (%+v, %v), loads=%d", third, err, loads)
    }

    // Concurrent same key with differing environment waits on inflight then re-evaluates.
    synctest.Test(t, func(t *testing.T) {
      t.Setenv("TTSC_TEST_EVAL_ENV", "one")
      var splitCalls atomic.Int32
      entered := make(chan struct{})
      release := make(chan struct{})
      doneA := make(chan any, 1)
      doneB := make(chan any, 1)
      splitRoot := filepath.Join(dir, "env-split")
      go func() {
        got, _ := store.Evaluate(file, splitRoot, func() (Evaluation, error) {
          splitCalls.Add(1)
          close(entered)
          <-release
          _, obs, readErr := ReadConfigFile(file)
          obs.Value = "one"
          return obs, readErr
        })
        doneA <- got.Value
      }()
      <-entered
      t.Setenv("TTSC_TEST_EVAL_ENV", "two")
      go func() {
        got, _ := store.Evaluate(file, splitRoot, func() (Evaluation, error) {
          splitCalls.Add(1)
          _, obs, readErr := ReadConfigFile(file)
          obs.Value = "two"
          return obs, readErr
        })
        doneB <- got.Value
      }()
      synctest.Wait()
      close(release)
      synctest.Wait()
      if vA, vB := <-doneA, <-doneB; vA != "one" || vB != "two" || splitCalls.Load() != 2 {
        t.Fatalf("differing-env concurrent evaluation = (%v, %v), calls=%d, want (one, two), 2", vA, vB, splitCalls.Load())
      }
    })

    // ReadConfigFile rejects a directory; openRegularInput rejects missing or replaced targets;
    // PhysicalLocation returns nil on an unresolvable path; HostInputMatches rejects mismatches.
    if _, _, err := ReadConfigFile(dir); err == nil {
      t.Fatal("ReadConfigFile on directory must fail")
    }
    fileStat, err := os.Stat(file)
    if err != nil {
      t.Fatal(err)
    }
    missing := filepath.Join(dir, "absent.json")
    if opened, err := openRegularInput(missing, fileStat); err == nil {
      opened.Close()
      t.Fatal("openRegularInput on missing file must fail")
    }
    otherFile := filepath.Join(dir, "other.json")
    if err := os.WriteFile(otherFile, []byte(`{"v":3}`), 0o600); err != nil {
      t.Fatal(err)
    }
    if opened, err := openRegularInput(otherFile, fileStat); err == nil {
      opened.Close()
      t.Fatal("openRegularInput when file identity changed must fail")
    }
    if got := PhysicalLocation(filepath.Join(dir, "bad\x00name")); got != nil {
      t.Fatalf("PhysicalLocation on invalid NUL path = %q, want nil", *got)
    }
    wrong := "0000000000000000000000000000000000000000000000000000000000000000"
    if regularFileMatches(missing, fileStat, wrong) {
      t.Fatal("regularFileMatches on missing file must return false")
    }
    phys := PhysicalPath(file)
    if (Evaluation{Complete: true, Inputs: []string{file}, Hashes: map[string]*string{file: &wrong}, Realpaths: map[string]*string{file: nil}}).Proven() {
      t.Fatal("Proven accepted mismatched hash/realpath nilness")
    }
    if HostInputMatches(file, &wrong, nil) {
      t.Fatal("HostInputMatches accepted half-nil pair")
    }
    if HostInputMatches(missing, &wrong, phys) {
      t.Fatal("HostInputMatches accepted missing target for non-nil hash")
    }
    if HostInputMatches(dir, &wrong, phys) {
      t.Fatal("HostInputMatches accepted non-directory hash for directory")
    }
    if HostInputMatches(file, &wrong, phys) {
      t.Fatal("HostInputMatches accepted mismatched file hash")
    }
    if got := PhysicalPathWitness(*phys); got == "" {
      t.Fatal("PhysicalPathWitness returned empty string for valid path")
    }
    if got := PhysicalPathWitness("/tmp/\xffinvalid"); got == "" {
      t.Fatal("PhysicalPathWitness returned empty string for non-UTF-8 path")
    }
  })
}
