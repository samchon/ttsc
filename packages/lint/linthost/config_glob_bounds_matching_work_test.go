package linthost

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"
)

// TestConfigGlobBoundsMatchingWork verifies that a selector with many braces or
// globstars answers without trying each combination.
//
// Sixty-four groups of two alternatives denote 2^64 names, and sixty-four
// globstars divide a path in more ways than that. A matcher that tries them one
// by one never ends.
//
//  1. Match the first and the last alternative and a miss of adjacent groups, of
//     empty alternatives and of character classes built by groups.
//  2. Match globstars between components with none and with many of them, and a
//     miss.
//  3. Require a compiled pattern to grow with its text and not with the names
//     that it denotes.
//  4. Ask a loaded config with such a selector for its rules.
//
// @evidence contracts/testing.md#behavioral-verification matchGlob, compileConfigGlob and a resolver that LoadConfigResolver read from a file answer for authored patterns and names.
// @evidence contracts/testing.md#independent-expectations Repeated letters decide each match by reading. A pattern of n bytes needs at most one node per byte and one that accepts.
// @evidence contracts/testing.md#distinguishing-cases A miss at the end of the name makes a matcher without kept states try every combination, which no limit of the test process allows. A pattern that is written out has 2^16 names or more, where the bound of the nodes is some hundred.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over literal strings and one temporary JSON file.
func TestConfigGlobBoundsMatchingWork(t *testing.T) {
  for _, size := range []int{16, 32, 64} {
    for _, row := range []struct {
      pattern, name string
      want          bool
    }{
      {strings.Repeat("{a,b}", size) + ".ts", strings.Repeat("a", size) + ".ts", true},
      {strings.Repeat("{a,b}", size) + ".ts", strings.Repeat("b", size) + ".ts", true},
      {strings.Repeat("{a,b}", size) + ".ts", strings.Repeat("a", size) + ".js", false},
      {strings.Repeat("{,a}", size) + ".ts", strings.Repeat("a", size) + ".ts", true},
      {strings.Repeat("{,a}", size) + ".ts", strings.Repeat("a", size) + ".js", false},
      {strings.Repeat("{,a}", size) + ".ts", "b.ts", false},
      {"[" + strings.Repeat("{a,b}", size) + "]", "a", true},
      {"[" + strings.Repeat("{a,b}", size) + "]", "c", false},
      {strings.Repeat("**/a/", size) + "good.ts", strings.Repeat("a/", size) + "good.ts", true},
      {strings.Repeat("**/a/", size) + "good.ts", strings.Repeat("a/", size*2) + "good.ts", true},
      {strings.Repeat("**/a/", size) + "good.ts", strings.Repeat("a/", size*2) + "bad.ts", false},
      {strings.Repeat("{**,*}/a/", size) + "good.ts", strings.Repeat("a/", size*2) + "good.ts", true},
      {strings.Repeat("{**,*}/a/", size) + "good.ts", strings.Repeat("a/", size*2) + "bad.ts", false},
    } {
      if got := matchGlob(row.pattern, row.name); got != row.want {
        t.Errorf("size %d: %q matches %q: %v, want %v", size, row.pattern, row.name, got, row.want)
      }
      if nodes := len(compileConfigGlob(row.pattern, filepath.Separator).nodes); nodes > len(row.pattern)+1 {
        t.Errorf("size %d: %q has %d nodes for %d bytes", size, row.pattern, nodes, len(row.pattern))
      }
    }
  }

  root := t.TempDir()
  raw, err := json.Marshal(map[string]any{"files": []string{strings.Repeat("{a,b}", 64) + ".ts"}, "rules": map[string]any{"no-var": "error"}})
  if err != nil {
    t.Fatal(err)
  }
  location := filepath.Join(root, "braces.json")
  writeFile(t, location, string(raw))
  resolver, err := LoadConfigResolver(&PluginEntry{Config: map[string]any{"configFile": location}}, root, filepath.Join(root, "tsconfig.json"))
  if err != nil {
    t.Fatal(err)
  }
  for name, want := range map[string]bool{
    strings.Repeat("a", 64) + ".ts": true,
    strings.Repeat("b", 64) + ".ts": true,
    strings.Repeat("a", 64) + ".js": false,
  } {
    if got := resolver.ResolveRules(filepath.Join(root, name)).Rules.Severity("no-var") == SeverityError; got != want {
      t.Errorf("the config applies to %s: %v, want %v", name, got, want)
    }
  }
}
