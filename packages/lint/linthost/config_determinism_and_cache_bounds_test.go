package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
  "time"
)

// TestConfigValidationOrderAndCacheBounds verifies deterministic key-order
// validation across all config/format/workspace validators and bounded memory
// and disk retention in configEvaluations.
//
// @evidence contracts/testing.md#behavioral-verification Exercises validateSiblingLintPluginEntry, ParseRulesWithOptions, parseExternalRuleMapInto, rejectUnknownConfigKeys, expandFormatBlock, rejectUnknownFormatKeys, and configEvaluations.keep/writeDisk directly in-process.
// @evidence contracts/testing.md#independent-expectations Lexicographic first-key selection is fixed by the deterministic validation contract; 30-day .json and 1-hour .tmp retention ages match pruneConfigCache.ts.
// @evidence contracts/testing.md#distinguishing-cases Supplies multiple invalid/unknown keys across 20 repeated calls per validator, tests memory eviction above limit, and tests expired vs fresh .json/.tmp and unrelated files in writeDisk.
// @evidence contracts/testing.md#execution-ownership Runs in-process with temp directories and an injected clock; zero subprocesses or network calls.
func TestConfigValidationOrderAndCacheBounds(t *testing.T) {
  for range 20 {
    if err := validateSiblingLintPluginEntry(map[string]any{"zeta": 1, "alpha": 2, "mid": 3}); err == nil || !strings.Contains(err.Error(), `"alpha"`) {
      t.Fatalf("validateSiblingLintPluginEntry expected alpha, got %v", err)
    }
    if _, _, err := ParseRulesWithOptions(map[string]any{"z-rule": "bogus", "a-rule": "bogus", "m-rule": "bogus"}); err == nil || !strings.Contains(err.Error(), `"a-rule"`) {
      t.Fatalf("ParseRulesWithOptions expected a-rule, got %v", err)
    }
    if _, _, err := parseExternalRuleMapInto(map[string]any{"z-rule": "bogus", "a-rule": "bogus"}); err == nil || !strings.Contains(err.Error(), `"a-rule"`) {
      t.Fatalf("parseExternalRuleMapInto expected a-rule, got %v", err)
    }
    if err := rejectUnknownConfigKeys(map[string]any{"zebra": true, "aardvark": true, "rules": map[string]any{}}, "lint.config.json"); err == nil || !strings.Contains(err.Error(), `"aardvark"`) {
      t.Fatalf("rejectUnknownConfigKeys expected aardvark, got %v", err)
    }
    if err := rejectUnknownFormatKeys(map[string]any{"zeta": true, "alpha": true, "semi": true}); err == nil || !strings.Contains(err.Error(), `"alpha"`) {
      t.Fatalf("rejectUnknownFormatKeys expected alpha, got %v", err)
    }
    if _, err := expandFormatBlock(map[string]any{
      "jsDoc": map[string]any{"zUnknown": true, "aUnknown": true},
    }); err == nil || !strings.Contains(err.Error(), `"aUnknown"`) {
      t.Fatalf("expandFormatBlock jsDoc expected aUnknown, got %v", err)
    }
    if _, err := expandFormatBlock(map[string]any{
      "jsDoc": map[string]any{"tagSynonyms": map[string]any{"zTag": 1, "aTag": 2}},
    }); err == nil || !strings.Contains(err.Error(), `"aTag"`) {
      t.Fatalf("expandFormatBlock tagSynonyms expected aTag, got %v", err)
    }
  }

  // Memory bound on configEvaluations.keep.
  now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
  tempRoot := realProjectPath(t.TempDir())
  projectDir := realProjectPath(t.TempDir())
  evals := newConfigEvaluations(func() []string { return []string{tempRoot} }, nil)
  evals.limit = 4
  evals.now = func() time.Time { return now }
  for i := range 10 {
    key := strings.Repeat("a", 63) + string(rune('0'+i%10))
    evals.keep(filepath.Join(projectDir, "cfg"+string(rune('a'+i))+".ts"), key, cachedConfigEvaluation{})
  }
  if len(evals.entries) != 4 {
    t.Fatalf("expected configEvaluations.entries bounded at 4, got %d", len(evals.entries))
  }

  // Disk-cache pruning on writeDisk: removes >=30d .json and >=1h .tmp, keeps fresh and unrelated files.
  cacheDir := filepath.Join(tempRoot, "ttsc-lint-config-cache")
  if err := os.MkdirAll(cacheDir, 0o755); err != nil {
    t.Fatal(err)
  }
  oldJSON := filepath.Join(cacheDir, strings.Repeat("0", 64)+".json")
  freshJSON := filepath.Join(cacheDir, strings.Repeat("1", 64)+".json")
  oldTmp := filepath.Join(cacheDir, strings.Repeat("2", 64)+".1234.abcd.tmp")
  freshTmp := filepath.Join(cacheDir, strings.Repeat("3", 64)+".1234.abcd.tmp")
  unrelated := filepath.Join(cacheDir, "keep-me.txt")
  badHex := filepath.Join(cacheDir, strings.Repeat("z", 64)+".json")
  badTmp := filepath.Join(cacheDir, strings.Repeat("4", 64)+".bad$name.tmp")
  for _, p := range []string{oldJSON, freshJSON, oldTmp, freshTmp, unrelated, badHex, badTmp} {
    writeFile(t, p, "{}")
  }
  expiredJSONTime := now.Add(-31 * 24 * time.Hour)
  freshJSONTime := now.Add(-29 * 24 * time.Hour)
  expiredTmpTime := now.Add(-2 * time.Hour)
  freshTmpTime := now.Add(-30 * time.Minute)
  _ = os.Chtimes(oldJSON, expiredJSONTime, expiredJSONTime)
  _ = os.Chtimes(freshJSON, freshJSONTime, freshJSONTime)
  _ = os.Chtimes(oldTmp, expiredTmpTime, expiredTmpTime)
  _ = os.Chtimes(freshTmp, freshTmpTime, freshTmpTime)
  _ = os.Chtimes(unrelated, expiredJSONTime, expiredJSONTime)
  _ = os.Chtimes(badHex, expiredJSONTime, expiredJSONTime)
  _ = os.Chtimes(badTmp, expiredTmpTime, expiredTmpTime)

  configPath := filepath.Join(projectDir, "lint.config.ts")
  writeKey := strings.Repeat("a", 64)
  if !evals.writeDisk(configPath, writeKey, cachedConfigEvaluation{Value: map[string]any{"rules": map[string]any{}}}) {
    t.Fatal("expected writeDisk to succeed")
  }
  for _, gone := range []string{oldJSON, oldTmp} {
    if _, err := os.Lstat(gone); !os.IsNotExist(err) {
      t.Errorf("expected expired cache file %s to be pruned, err=%v", filepath.Base(gone), err)
    }
  }
  for _, kept := range []string{freshJSON, freshTmp, unrelated, badHex, badTmp, filepath.Join(cacheDir, writeKey+".json")} {
    if _, err := os.Lstat(kept); err != nil {
      t.Errorf("expected cache file %s to remain, err=%v", filepath.Base(kept), err)
    }
  }
}
