package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestConfigCacheReusesEvaluationUntilContentChanges verifies loadCachedConfigEvaluation
// reuses an unchanged config evaluation and retries after an authored content edit.
//
// The counting evaluator runs in the Go process, independently returning a new
// generation per call. Three loads require first evaluation, unchanged reuse
// and content invalidation; no real script child, separate compiler invocation
// or dependency-graph policy is observed.
//
//  1. Write a config file and load it through a call-counting evaluator.
//  2. Load it again unchanged; assert the evaluator did not run a second time.
//  3. Rewrite the file with new content and load again; assert the evaluator
//     ran and the freshly evaluated value is returned.
//  4. Load another config and then both without the disk; assert that the memory
//     answers for each and holds nothing of the text before the edit
//     (samchon/ttsc#2933).
//
// @evidence contracts/testing.md#behavioral-verification loadCachedConfigEvaluation reuses the first evaluated generation for unchanged bytes and returns generation two only after an authored content edit. The memory then holds one evaluation for each of two configs.
// @evidence contracts/testing.md#independent-expectations The call-counting evaluator creates distinct generation markers; literal counts one and two reflect the promised reuse/invalidation contract, not hash implementation.
// @evidence contracts/testing.md#distinguishing-cases First miss, unchanged hit and changed-content miss distinguish all three transitions, and a second config must neither evict the first nor share its value; failed-result retry belongs to ConfigCacheDoesNotMemoizeFailedEvaluation.
// @evidence contracts/testing.md#execution-ownership This discoverable Go entry owns the case described above. Direct loadCachedConfigEvaluation calls use one temporary config, a counting evaluator and an authored content edit in the shared Go process; generation markers observe reuse and invalidation without evaluating a real config script.
func TestConfigCacheReusesEvaluationUntilContentChanges(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  cfg := filepath.Join(t.TempDir(), "lint.config.ts")
  if err := os.WriteFile(cfg, []byte("// v1\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  calls := 0
  eval := func(string) (any, error) {
    calls++
    return map[string]any{"generation": float64(calls)}, nil
  }

  kept := configEvaluationsIn(t.TempDir())
  first, err := loadCachedConfigValue(kept, cfg, eval)
  if err != nil {
    t.Fatalf("first load: %v", err)
  }
  if got := configCacheGeneration(first); got != 1 {
    t.Fatalf("first load: generation = %v, want 1", got)
  }

  second, err := loadCachedConfigValue(kept, cfg, eval)
  if err != nil {
    t.Fatalf("second load: %v", err)
  }
  if calls != 1 {
    t.Fatalf("unchanged config re-evaluated: evaluator ran %d times, want 1", calls)
  }
  if got := configCacheGeneration(second); got != 1 {
    t.Fatalf("second load: generation = %v, want cached 1", got)
  }

  if err := os.WriteFile(cfg, []byte("// v2 — changed\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  third, err := loadCachedConfigValue(kept, cfg, eval)
  if err != nil {
    t.Fatalf("third load: %v", err)
  }
  if calls != 2 {
    t.Fatalf("changed config not re-evaluated: evaluator ran %d times, want 2", calls)
  }
  if got := configCacheGeneration(third); got != 2 {
    t.Fatalf("third load: generation = %v, want 2", got)
  }

  // Two active configs keep one evaluation each, and the edited text keeps none.
  // Without a disk folder only the memory can answer.
  other := filepath.Join(filepath.Dir(cfg), "other.config.ts")
  if err := os.WriteFile(other, []byte("// v1\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  if value, err := loadCachedConfigValue(kept, other, eval); err != nil || configCacheGeneration(value) != 3 {
    t.Fatalf("another config: %v, %v, want generation 3", value, err)
  }
  kept.temporaries = func() []string { return nil }
  for location, want := range map[string]float64{cfg: 2, other: 3} {
    if value, err := loadCachedConfigValue(kept, location, eval); err != nil || configCacheGeneration(value) != want {
      t.Errorf("%s: %v, %v, want the kept generation %v", filepath.Base(location), value, err, want)
    }
  }
  if len(kept.entries) != 2 {
    t.Errorf("the memory holds %d evaluations of two configs", len(kept.entries))
  }
}

// configCacheGeneration reads the marker the call-counting evaluator stamps
// into its result, or -1 when the value is not the expected shape.
func configCacheGeneration(value any) float64 {
  obj, ok := value.(map[string]any)
  if !ok {
    return -1
  }
  generation, _ := obj["generation"].(float64)
  return generation
}
