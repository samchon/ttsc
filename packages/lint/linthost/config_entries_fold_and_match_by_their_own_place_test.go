package linthost

import (
  "fmt"
  "os"
  "path/filepath"
  "testing"
)

// TestConfigEntriesFoldAndMatchByTheirOwnPlace verifies that a file gets the
// rules of exactly the entries that select it, whatever their number and base.
//
// Files that match the same entries share one folded map. A key that forgets an
// entry gives one file the rules of another. Each config of an extends chain has
// its own base, and a pattern counts from there.
//
//  1. Fold more entries than one machine word has bits, and resolve files that
//     differ in the last of them only.
//  2. Resolve one file through entries whose bases alternate.
//  3. Match a pattern that has no base.
//  4. Look for the stored name of present, folded, ambiguous and absent entries.
//  5. Flatten a config with a global ignore, and read the rules its plugins name.
//
// @evidence contracts/testing.md#behavioral-verification ConfigStore.ResolveRules, matchAnyPattern, storedEntryName and Flatten answer for authored entries and an owned directory.
// @evidence contracts/testing.md#independent-expectations The authored pattern of each entry selects its file by reading it, the last matching entry wins, and a directory listing holds the stored names.
// @evidence contracts/testing.md#distinguishing-cases The two files share the first 64 entries and differ in one later entry each. The base repeats after another one. A name found exactly, by case, twice by case and not at all has its own answer.
// @evidence contracts/testing.md#execution-ownership Direct calls in this Go process on a temporary directory. The ambiguous names exist only where the file system keeps two names that differ in case.
func TestConfigEntriesFoldAndMatchByTheirOwnPlace(t *testing.T) {
  root := realProjectPath(t.TempDir())
  crowded := &ConfigStore{folded: newBoundedMap[configFoldKey, foldedRuleConfig](configFoldCacheLimit)}
  for index := range 64 {
    crowded.entries = append(crowded.entries, ConfigEntry{BaseDir: root, Rules: RuleConfig{fmt.Sprintf("rule-%d", index): SeverityWarn}})
  }
  crowded.entries = append(crowded.entries,
    ConfigEntry{BaseDir: root, Files: []string{"left/**"}, Rules: RuleConfig{"no-var": SeverityError}},
    ConfigEntry{BaseDir: root, Files: []string{"right/**"}, Rules: RuleConfig{"no-var": SeverityWarn}},
  )
  for range 2 {
    for directory, want := range map[string]Severity{"left": SeverityError, "right": SeverityWarn, "other": SeverityOff} {
      resolved := crowded.ResolveRules(filepath.Join(root, directory, "main.ts"))
      if got := resolved.ruleSeverity("no-var"); got != want || resolved.ruleSeverity("rule-63") != SeverityWarn {
        t.Errorf("%s has no-var at %v, want %v", directory, got, want)
      }
    }
  }

  nested := filepath.Join(root, "nested")
  alternating := &ConfigStore{entries: []ConfigEntry{
    {BaseDir: root, Files: []string{"nested/*.ts"}, Rules: RuleConfig{"no-var": SeverityError}},
    {BaseDir: nested, Files: []string{"./main.ts"}, Rules: RuleConfig{"no-eval": SeverityError}},
    {BaseDir: root, Files: []string{"nested/*.js"}, Rules: RuleConfig{"no-var": SeverityOff}},
  }}
  if resolved := alternating.ResolveRules(filepath.Join(nested, "main.ts")); resolved.ruleSeverity("no-var") != SeverityError || resolved.ruleSeverity("no-eval") != SeverityError {
    t.Errorf("entries with alternating bases give %v", resolved.Rules)
  }

  for name, want := range map[string]bool{"src/main.ts": true, "./src/main.ts": true, "src/main.js": false} {
    if got := matchAnyPattern("", []string{"src/*.ts"}, name); got != want {
      t.Errorf("%s matches a pattern without a base: %t, want %t", name, got, want)
    }
  }

  names := filepath.Join(root, "names")
  for _, name := range []string{"Index.ts", "ab", "AB"} {
    writeFile(t, filepath.Join(names, name), "")
  }
  ambiguous := "Ab"
  if entries, err := os.ReadDir(names); err != nil {
    t.Fatal(err)
  } else if len(entries) == 2 {
    // The file system keeps one of the two names, the first.
    ambiguous = "ab"
  }
  for _, lookup := range []struct{ directory, name, want string }{
    {names, "Index.ts", "Index.ts"},
    {names, "INDEX.ts", "Index.ts"},
    {names, "Ab", ambiguous},
    {names, "absent.ts", "absent.ts"},
    {filepath.Join(root, "absent"), "Index.ts", "Index.ts"},
  } {
    if got := storedEntryName(lookup.directory, lookup.name); got != lookup.want {
      t.Errorf("%s is stored as %s, want %s", lookup.name, got, lookup.want)
    }
  }
  if got := storedRelativeSpelling(names, "./Index.ts"); got != "./Index.ts" {
    t.Errorf("a path with an empty step is spelled %s", got)
  }

  store, err := parseExternalConfigStore(map[string]any{
    "ignores": []any{"dist/**"},
    "rules":   map[string]any{"no-var": "off"},
    "plugins": map[string]any{
      "":     map[string]any{"rules": []any{"nameless"}},
      "demo": map[string]any{"rules": []any{"first", "", float64(7)}},
      "bare": "package",
    },
  }, root)
  if err != nil {
    t.Fatal(err)
  }
  if flat := store.Flatten(); len(flat) != 1 || flat["no-var"] != SeverityOff {
    t.Errorf("the flat config is %v", flat)
  }
  namespaces, rules := declaredPluginMetadataOf(store)
  if got, want := fmt.Sprint(sortedKeys(namespaces), sortedKeys(rules)), "[bare demo] [demo/first first]"; got != want {
    t.Errorf("the plugins declare %s, want %s", got, want)
  }
  if _, err := parseExternalConfigStore([]any{}, root); err == nil || err.Error() != "@ttsc/lint: config must be an ITtscLintConfig object, got []interface {}" {
    t.Errorf("a list is a config: %v", err)
  }
}
