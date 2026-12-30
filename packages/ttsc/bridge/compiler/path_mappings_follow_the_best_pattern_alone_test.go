package compiler

import (
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/collections"
  "github.com/microsoft/TypeScript/tsc/internal/core"
)

// TestPathMappingsFollowTheBestPatternAlone verifies which targets a "paths"
// table gives a name that several patterns could cover.
//
// The checker has already read the module behind the name. A plugin that takes
// the targets of another pattern writes an import of a module that was never
// checked.
//
//  1. Ask for names that an exact pattern, a longer prefix or an earlier
//     declaration decides.
//  2. Ask for names that a wildcard covers with nothing, with too little and not
//     at all.
//  3. Require every target of the chosen pattern in its order, and those of no
//     other.
//  4. Require no table for options without an entry.
//
// @evidence contracts/testing.md#behavioral-verification PathMappingsOf and Targets answer for tables written in the case, and every answer is compared whole.
// @evidence contracts/testing.md#independent-expectations TypeScript documents the order: an exact name, then the longest text before the wildcard, then the earlier declaration. The targets are written out for each name.
// @evidence contracts/testing.md#distinguishing-cases Each pattern leads to a target of its own. *-styles has the longer text and @app/* the longer prefix. The two patterns of one prefix are asked in both orders. @lib/x starts and ends as @lib/x*x does, but has no room for both halves. A catch-all covers @app/widget too, and must not add its target.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over literal options. No Program is loaded.
func TestPathMappingsFollowTheBestPatternAlone(t *testing.T) {
  type entry = collections.MapEntry[string, []string]
  styles := entry{Key: "*-styles", Value: []string{"./styles/*"}}
  app := entry{Key: "@app/*", Value: []string{"./app/*", "./generated/*", "./app/*/index"}}
  main := entry{Key: "@app/main", Value: []string{"./entry.ts"}}
  suffixed := entry{Key: "@a/*x", Value: []string{"./suffixed/*"}}
  open := entry{Key: "@a/*", Value: []string{"./open/*"}}
  anywhere := entry{Key: "*", Value: []string{"./anywhere/*"}}
  overlap := entry{Key: "@lib/x*x", Value: []string{"./overlap/[*]"}}
  doubled := entry{Key: "@lib/*sub/*", Value: []string{"./doubled/*"}}
  repeated := entry{Key: "@twice/*", Value: []string{"./*/*"}}
  empty := entry{Key: "@empty/*", Value: nil}

  for _, scenario := range []struct {
    label   string
    table   []entry
    name    string
    want    []string
    matched bool
  }{
    {"exact name before a wildcard", []entry{styles, app, main}, "@app/main", []string{"./entry.ts"}, true},
    {"longest prefix", []entry{styles, app, main}, "@app/foo-styles", []string{"./app/foo-styles", "./generated/foo-styles", "./app/foo-styles/index"}, true},
    {"suffix alone", []entry{styles, app, main}, "bar-styles", []string{"./styles/bar"}, true},
    {"equal prefixes, the suffixed one first", []entry{suffixed, open}, "@a/zx", []string{"./suffixed/z"}, true},
    {"equal prefixes, the open one first", []entry{open, suffixed}, "@a/zx", []string{"./open/zx"}, true},
    {"no weaker pattern beside the best one", []entry{anywhere, app}, "@app/widget", []string{"./app/widget", "./generated/widget", "./app/widget/index"}, true},
    {"catch-all", []entry{anywhere, app}, "other/name", []string{"./anywhere/other/name"}, true},
    {"no room between prefix and suffix", []entry{overlap}, "@lib/x", nil, false},
    {"no suffix", []entry{overlap}, "@lib/", nil, false},
    {"nothing between prefix and suffix", []entry{overlap}, "@lib/xx", []string{"./overlap/[]"}, true},
    {"text between prefix and suffix", []entry{overlap}, "@lib/xyx", []string{"./overlap/[y]"}, true},
    {"two wildcards", []entry{doubled}, "@lib/sub/thing", nil, false},
    {"another suffix", []entry{styles, suffixed}, "@a/other", nil, false},
    {"part of an exact name", []entry{main}, "@app/main/deep", nil, false},
    {"only the first wildcard of a target", []entry{repeated}, "@twice/a", []string{"./a/*"}, true},
    {"a pattern without targets", []entry{empty, anywhere}, "@empty/a", nil, true},
  } {
    options := &core.CompilerOptions{Paths: collections.NewOrderedMapFromList(scenario.table)}
    targets, matched := PathMappingsOf(options).Targets(scenario.name)
    if matched != scenario.matched || !slices.Equal(targets, scenario.want) {
      t.Errorf("%s: %s leads to %q (matched %v), want %q (matched %v)", scenario.label, scenario.name, targets, matched, scenario.want, scenario.matched)
    }
  }

  for label, options := range map[string]*core.CompilerOptions{
    "no table":       {},
    "an empty table": {Paths: collections.NewOrderedMapFromList([]entry{})},
  } {
    if mappings := PathMappingsOf(options); mappings != nil {
      t.Errorf("%s gave mappings", label)
    }
  }
}
