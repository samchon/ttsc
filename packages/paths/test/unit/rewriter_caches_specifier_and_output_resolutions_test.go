package paths_test

import (
  "path/filepath"
  "testing"
)

// TestRewriterCachesSpecifierAndOutputResolutions verifies per-Program specifier
// and output-path caches serve repeated lookups and misses consistently without
// walking files when outDir is absent.
//
//  1. Build a rewriter with initialized specifier and output-path caches.
//  2. Resolve both a matching specifier and a non-matching specifier twice, and
//     assert both hits and misses are cached with identical results.
//  3. Map a source file inside rootDir and a source file outside rootDir twice,
//     and assert both output mappings are cached with identical results.
//
// @evidence contracts/testing.md#behavioral-verification Calls pathsResolveSource and pathsOutputPathForSource on a cache-enabled rewriter and asserts both hit and miss results match and populate the per-Program caches.
// @evidence contracts/testing.md#independent-expectations Expected resolved source path, miss status, and mapped .js output path derive directly from the fixture paths and rootDir/outDir layout.
// @evidence contracts/testing.md#distinguishing-cases Owns per-Program specifier/output caching and negative-cache hit behavior; uncached synthetic rewriter edge cases remain owned by the helper resolution tests.
// @evidence contracts/testing.md#execution-ownership Go unit test in packages/paths/test/unit invoking driver helpers directly via linkname with no filesystem I/O or subprocesses.
func TestRewriterCachesSpecifierAndOutputResolutions(t *testing.T) {
  root := filepath.ToSlash(t.TempDir())
  src := root + "/src"
  out := root + "/dist"
  target := src + "/util.ts"
  rewriter := &pathsRewriter{
    basePath: root,
    outDir:   out,
    rootDir:  src,
    patterns: []pathsPathPattern{
      {pattern: "@app/*", targets: []string{"src/*"}},
    },
    sourceFiles: map[string]string{
      target: target,
    },
    resolvedSpecs:   map[string]pathsResolvedSpec{},
    resolvedOutputs: map[string]string{},
  }

  got, ok := pathsResolveSource(rewriter, "@app/util")
  if !ok || got != target {
    t.Fatalf("first resolveSource(@app/util) = (%q, %v), want (%q, true)", got, ok, target)
  }
  if cached, exists := rewriter.resolvedSpecs["@app/util"]; !exists || !cached.matched || !cached.first || cached.source != target {
    t.Fatalf("expected cached hit for @app/util, got (%+v, %v)", cached, exists)
  }
  got2, ok2 := pathsResolveSource(rewriter, "@app/util")
  if !ok2 || got2 != target {
    t.Fatalf("cached resolveSource(@app/util) = (%q, %v), want (%q, true)", got2, ok2, target)
  }

  if miss, ok := pathsResolveSource(rewriter, "@app/missing"); ok || miss != "" {
    t.Fatalf("resolveSource(@app/missing) = (%q, %v), want (\"\", false)", miss, ok)
  }
  if cached, exists := rewriter.resolvedSpecs["@app/missing"]; !exists || !cached.matched || cached.first || cached.source != "" {
    t.Fatalf("expected cached miss for @app/missing, got (%+v, %v)", cached, exists)
  }

  wantOut := out + "/util.js"
  if out1 := pathsOutputPathForSource(rewriter, target); out1 != wantOut {
    t.Fatalf("first outputPathForSource = %q, want %q", out1, wantOut)
  }
  if cached, exists := rewriter.resolvedOutputs[target]; !exists || cached != wantOut {
    t.Fatalf("expected cached output path %q, got (%q, %v)", wantOut, cached, exists)
  }
  if out2 := pathsOutputPathForSource(rewriter, target); out2 != wantOut {
    t.Fatalf("cached outputPathForSource = %q, want %q", out2, wantOut)
  }

  outside := root + "/other/file.ts"
  if out1 := pathsOutputPathForSource(rewriter, outside); out1 != "" {
    t.Fatalf("outside outputPathForSource = %q, want empty", out1)
  }
  if cached, exists := rewriter.resolvedOutputs[outside]; !exists || cached != "" {
    t.Fatalf("expected cached empty output for outside path, got (%q, %v)", cached, exists)
  }
}
