package linthost

import (
  "encoding/json"
  "path/filepath"
  "testing"
)

// TestConfigStoreSharedFoldPreservesCallerOwnershipAndO1Lookup verifies that
// ConfigStore's pure matched-entry fold cache shares folded maps internally
// while returning caller-owned copies from ResolveRules and preserving fallback
// alias lookup for directly constructed ResolvedRuleConfig values.
//
//  1. Build a scoped ConfigStore with global ignores, base rules, and file overrides.
//  2. Mutate Maps and option bytes returned by ResolveRules and verify subsequent calls stay intact.
//  3. Verify canonical O(1) lookup misses alongside legacy non-canonical alias fallback.
//
// @evidence contracts/testing.md#behavioral-verification Exercises ConfigStore.ResolveRules, resolveRulesShared, ResolvedRuleConfig.RuleOptions and ruleSeverity across scoped entries and direct structs.
// @evidence contracts/testing.md#independent-expectations ConfigStore entry-precedence and defensive-copy contracts independently dictate severities, options and mutation isolation.
// @evidence contracts/testing.md#distinguishing-cases Covers matching shared subsets, override subsets, global ignore, caller mutation isolation, canonical miss and legacy non-canonical alias lookup.
// @evidence contracts/testing.md#execution-ownership Pure Go unit test over an in-memory ConfigStore and temporary directory root without launching a compiler or host.
func TestConfigStoreSharedFoldPreservesCallerOwnershipAndO1Lookup(t *testing.T) {
  root := t.TempDir()
  basePath := filepath.Join(root, "base.lint.config.json")
  writeFile(t, basePath, `{
    "ignores": ["dist/**"],
    "rules": {
      "eslint/no-var": "error",
      "no-restricted-imports": ["error", {"paths": ["lodash"]}]
    }
  }`)
  store, err := parseExternalConfigStore(map[string]any{
    "extends": "./base.lint.config.json",
    "files":   []any{"**/*.test.ts"},
    "rules": map[string]any{
      "no-var": "warn",
    },
  }, root)
  if err != nil {
    t.Fatalf("parseExternalConfigStore: %v", err)
  }

  aFile := filepath.Join(root, "src", "a.ts")
  bFile := filepath.Join(root, "src", "b.ts")
  testFile := filepath.Join(root, "src", "a.test.ts")
  ignoredFile := filepath.Join(root, "dist", "out.ts")

  first := store.ResolveRules(aFile)
  if first.Ignored || !first.canonicalKeys {
    t.Fatalf("unexpected resolved flags: %+v", first)
  }
  if first.ruleSeverity("no-var") != SeverityError || first.ruleSeverity("eslint/no-var") != SeverityError {
    t.Fatalf("expected error severity for no-var, got %v", first.Rules)
  }
  if first.ruleSeverity("non-existent-rule") != SeverityOff {
    t.Fatalf("expected SeverityOff for missing rule")
  }
  if got := first.RuleOptions("no-var"); got != nil {
    t.Fatalf("expected nil options for optionless rule, got %s", got)
  }
  origOpt := string(first.RuleOptions("no-restricted-imports"))
  if origOpt == "" {
    t.Fatal("expected non-empty options for no-restricted-imports")
  }

  // Mutate caller-owned maps and bytes returned by ResolveRules.
  first.Rules["no-var"] = SeverityOff
  first.Options["no-restricted-imports"][0] = 'X'
  first.Options["injected"] = json.RawMessage(`true`)

  second := store.ResolveRules(bFile)
  if second.ruleSeverity("no-var") != SeverityError {
    t.Fatalf("caller mutation leaked into store fold cache: got %v", second.ruleSeverity("no-var"))
  }
  if got := string(second.RuleOptions("no-restricted-imports")); got != origOpt {
    t.Fatalf("caller option byte mutation leaked: got %q, want %q", got, origOpt)
  }
  if second.RuleOptions("injected") != nil {
    t.Fatal("caller map insertion leaked into store fold cache")
  }

  memo := &cycleMemo{}
  sharedA, enabledA := store.resolveRulesShared(aFile, memo)
  sharedB, enabledB := store.resolveRulesShared(bFile, memo)
  if !enabledA || !enabledB || sharedA.ruleSeverity("no-var") != SeverityError || sharedB.ruleSeverity("no-var") != SeverityError {
    t.Fatalf("shared resolution mismatch: a=%+v b=%+v", sharedA, sharedB)
  }

  sharedTest, enabledTest := store.resolveRulesShared(testFile, memo)
  if !enabledTest || sharedTest.ruleSeverity("no-var") != SeverityWarn {
    t.Fatalf("override file expected SeverityWarn, got %v", sharedTest.ruleSeverity("no-var"))
  }

  ignored, enabledIgnored := store.resolveRulesShared(ignoredFile, memo)
  if !ignored.Ignored || enabledIgnored {
    t.Fatalf("expected dist/out.ts to be ignored, got ignored=%v enabled=%v", ignored.Ignored, enabledIgnored)
  }

  // Directly constructed ResolvedRuleConfig (canonicalKeys == false) must still
  // resolve non-canonical stored keys via fallback scanning.
  legacy := ResolvedRuleConfig{
    Rules:   RuleConfig{"eslint/no-var": SeverityWarn},
    Options: RuleOptionsMap{"eslint/no-else-return": json.RawMessage(`{"allowElseIf":false}`)},
  }
  if legacy.ruleSeverity("no-var") != SeverityWarn {
    t.Fatalf("legacy non-canonical severity fallback failed: got %v", legacy.ruleSeverity("no-var"))
  }
  if got := string(legacy.RuleOptions("no-else-return")); got != `{"allowElseIf":false}` {
    t.Fatalf("legacy non-canonical options fallback failed: got %q", got)
  }
}
