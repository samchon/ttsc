package linthost

import (
  "encoding/json"
  "path/filepath"
  "reflect"
  "testing"
)

// TestConfigStoreResolvedRulesBelongToTheCaller verifies that a caller can
// change the rules it was given without changing those of any other file.
//
// The files that match the same entries share one folded map in the store. A
// caller that received this map itself could rewrite the rules of them all.
//
//  1. Resolve two files of the same entries, one that a later entry overrides and
//     one that is ignored.
//  2. Change a severity, an option byte and an option name in the answer for the
//     first file.
//  3. Resolve all of them again, as a caller and as the engine does.
//  4. Require the engine to get one and the same map for the first two files.
//
// @evidence contracts/testing.md#behavioral-verification A parsed store answers through ResolveRules and through the shared resolution of the engine, before and after a caller writes into its answer.
// @evidence contracts/testing.md#independent-expectations The severities and the option payload are the literals of the two authored configs.
// @evidence contracts/testing.md#distinguishing-cases A changed value, a changed payload byte and an added name are separate writes. The second file has the same entries as the first, the third has one more, and the fourth has none.
// @evidence contracts/testing.md#execution-ownership Parses two authored configs and resolves paths in this Go process. No engine, compiler or command runs.
func TestConfigStoreResolvedRulesBelongToTheCaller(t *testing.T) {
  const imports = `{"paths":["lodash"]}`
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "base.lint.config.json"), `{
    "ignores": ["dist/**"],
    "rules": {
      "eslint/no-var": "error",
      "no-restricted-imports": ["error", {"paths": ["lodash"]}]
    }
  }`)
  store, err := parseExternalConfigStore(map[string]any{
    "extends": "./base.lint.config.json",
    "files":   []any{"**/*.test.ts"},
    "rules":   map[string]any{"no-var": "warn"},
  }, root)
  if err != nil {
    t.Fatal(err)
  }

  rows := []struct {
    file    string
    ignored bool
    noVar   Severity
    imports string
  }{
    {filepath.Join(root, "src", "a.ts"), false, SeverityError, imports},
    {filepath.Join(root, "src", "b.ts"), false, SeverityError, imports},
    {filepath.Join(root, "src", "a.test.ts"), false, SeverityWarn, imports},
    {filepath.Join(root, "dist", "out.ts"), true, SeverityOff, ""},
  }
  check := func(when string, file string, resolved ResolvedRuleConfig, ignored bool, noVar Severity, imports string) {
    t.Helper()
    if resolved.Ignored != ignored || resolved.ruleSeverity("no-var") != noVar || string(resolved.RuleOptions("no-restricted-imports")) != imports {
      t.Errorf("%s, %s: ignored %t, no-var %v, imports %s", when, file, resolved.Ignored, resolved.ruleSeverity("no-var"), resolved.RuleOptions("no-restricted-imports"))
    }
    if resolved.RuleOptions("no-var") != nil || resolved.RuleOptions("injected") != nil {
      t.Errorf("%s, %s: options nobody authored in %v", when, file, resolved.Options)
    }
  }
  for _, row := range rows {
    check("at first", row.file, store.ResolveRules(row.file), row.ignored, row.noVar, row.imports)
  }

  given := store.ResolveRules(rows[0].file)
  if len(given.Options["no-restricted-imports"]) == 0 {
    t.Fatal("the first file has no payload to write into")
  }
  given.Rules["no-var"] = SeverityOff
  given.Options["no-restricted-imports"][0] = 'X'
  given.Options["injected"] = json.RawMessage(`true`)

  memo := &cycleMemo{}
  for _, row := range rows {
    check("to a caller after the writes", row.file, store.ResolveRules(row.file), row.ignored, row.noVar, row.imports)
    shared, enabled := store.resolveRulesShared(row.file, memo)
    check("to the engine after the writes", row.file, shared, row.ignored, row.noVar, row.imports)
    if enabled == row.ignored {
      t.Errorf("%s: has enabled rules %t", row.file, enabled)
    }
  }

  first, _ := store.resolveRulesShared(rows[0].file, memo)
  second, _ := store.resolveRulesShared(rows[1].file, memo)
  if reflect.ValueOf(first.Rules).Pointer() != reflect.ValueOf(second.Rules).Pointer() {
    t.Error("two files of the same entries were folded twice for the engine")
  }
}
