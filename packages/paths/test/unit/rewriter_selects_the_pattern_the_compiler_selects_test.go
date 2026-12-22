package paths_test

import (
  "reflect"
  "testing"
)

// TestRewriterSelectsThePatternTheCompilerSelects verifies the precedence among
// overlapping paths patterns.
//
// tsc's matchPatternOrExact tries exact keys first, then takes the wildcard with
// the longest literal prefix, and only a strictly longer one displaces an
// earlier declaration. It then tries that pattern's targets alone. Any other
// choice rewrites an import to a module the checker never resolved.
//
//  1. Order a table of twenty interleaved patterns and compare the whole sequence.
//  2. Resolve specifiers that several patterns match.
//  3. Resolve one through both declaration orders of an equal prefix.
//  4. Require failure where the best pattern's target is missing.
//
// @evidence contracts/testing.md#behavioral-verification orderPatterns returns exact patterns first, then three prefix lengths in descending order, each rank in declaration order. resolveSource then picks @app/* over *-styles, the exact @app/main over @app/*, the suffix pattern when nothing else matches, and the first of two equal prefixes. It resolves nothing when only a weaker pattern has a source.
// @evidence contracts/testing.md#independent-expectations The order is TypeScript's documented matching rule, written out as four literal groups. Every competing pattern leads to another authored source, so the returned path names the pattern.
// @evidence contracts/testing.md#distinguishing-cases Twenty entries exceed the length below which Go's unstable sort keeps equal entries in place. *-styles has the longer total text and @app/* the longer prefix. The missing target competes with a catch-all whose target exists, and another specifier proves that catch-all works.
// @evidence contracts/testing.md#execution-ownership orderPatterns and resolveSource run in the Go test process on literal slices and maps. No checker, Program or filesystem resolution is involved.
func TestRewriterSelectsThePatternTheCompilerSelects(t *testing.T) {
  patterns := []pathsPathPattern{}
  for _, pattern := range []string{
    "@a/*s0", "@e0", "@a/b/*s1", "@a/b/c/*s2",
    "@a/*s3", "@e1", "@a/b/*s4", "@a/b/c/*s5",
    "@a/*s6", "@e2", "@a/b/*s7", "@a/b/c/*s8",
    "@a/*s9", "@e3", "@a/b/*s10", "@a/b/c/*s11",
    "@a/*s12", "@e4", "@a/b/*s13", "@a/b/c/*s14",
  } {
    patterns = append(patterns, pathsPathPattern{pattern: pattern, targets: []string{"src/*"}})
  }
  pathsOrderPatterns(patterns)
  got := []string{}
  for _, pattern := range patterns {
    got = append(got, pattern.pattern)
  }
  if want := []string{
    "@e0", "@e1", "@e2", "@e3", "@e4",
    "@a/b/c/*s2", "@a/b/c/*s5", "@a/b/c/*s8", "@a/b/c/*s11", "@a/b/c/*s14",
    "@a/b/*s1", "@a/b/*s4", "@a/b/*s7", "@a/b/*s10", "@a/b/*s13",
    "@a/*s0", "@a/*s3", "@a/*s6", "@a/*s9", "@a/*s12",
  }; !reflect.DeepEqual(got, want) {
    t.Errorf("pattern order: got %q, want %q", got, want)
  }

  styles := pathsPathPattern{pattern: "*-styles", targets: []string{"src/styles/*"}}
  app := pathsPathPattern{pattern: "@app/*", targets: []string{"src/app/*"}}
  entry := pathsPathPattern{pattern: "@app/main", targets: []string{"src/entry.ts"}}
  suffixed := pathsPathPattern{pattern: "@a/*x", targets: []string{"src/tie/x/*"}}
  open := pathsPathPattern{pattern: "@a/*", targets: []string{"src/tie/all/*"}}
  anywhere := pathsPathPattern{pattern: "*", targets: []string{"src/anywhere/*"}}
  sources := map[string]string{}
  for _, source := range []string{
    "/repo/src/styles/@app/foo.ts", "/repo/src/styles/bar.ts",
    "/repo/src/app/foo-styles.ts", "/repo/src/app/main.ts", "/repo/src/entry.ts",
    "/repo/src/tie/x/z.ts", "/repo/src/tie/all/zx.ts",
    "/repo/src/anywhere/@app/widget.ts", "/repo/src/anywhere/other.ts",
  } {
    sources[source] = source
  }
  for _, scenario := range []struct {
    name      string
    patterns  []pathsPathPattern
    specifier string
    want      string
  }{
    {"longest prefix", []pathsPathPattern{styles, app, entry}, "@app/foo-styles", "/repo/src/app/foo-styles.ts"},
    {"exact before wildcard", []pathsPathPattern{styles, app, entry}, "@app/main", "/repo/src/entry.ts"},
    {"suffix alone", []pathsPathPattern{styles, app, entry}, "bar-styles", "/repo/src/styles/bar.ts"},
    {"tie, suffixed declared first", []pathsPathPattern{suffixed, open}, "@a/zx", "/repo/src/tie/x/z.ts"},
    {"tie, open declared first", []pathsPathPattern{open, suffixed}, "@a/zx", "/repo/src/tie/all/zx.ts"},
    {"no fall-through", []pathsPathPattern{anywhere, app}, "@app/widget", ""},
    {"catch-all", []pathsPathPattern{anywhere, app}, "other", "/repo/src/anywhere/other.ts"},
  } {
    pathsOrderPatterns(scenario.patterns)
    rewriter := &pathsRewriter{basePath: "/repo", patterns: scenario.patterns, sourceFiles: sources}
    if source, ok := pathsResolveSource(rewriter, scenario.specifier); ok != (scenario.want != "") || source != scenario.want {
      t.Errorf("%s: source=%q ok=%v, want %q", scenario.name, source, ok, scenario.want)
    }
  }
}
