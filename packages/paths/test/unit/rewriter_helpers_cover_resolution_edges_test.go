package paths_test

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestRewriterHelpersCoverResolutionEdges verifies path matching and output math.
//
// Command tests exercise the linked plugin on real source text. These pure helper
// checks pin the resolver edge cases that are difficult to force through a
// single TypeScript fixture: exact patterns, extension fallbacks, index files,
// out-of-root sources, and empty path configuration.
//
// 1. Build a synthetic rewriter with exact, wildcard, fallback, and index targets.
// 2. Below the root of each platform, exercise source lookup, rewrite decisions, emitted extensions, and path helpers.
// 3. Assert unresolved aliases and unsafe relative outputs are left unchanged.
//
// @evidence contracts/testing.md#behavioral-verification Calls paths helpers on synthetic exact/wildcard/fallback/index sources and asserts source identity, relative JS output, unresolved preservation, containment and extension/path calculations.
// @evidence contracts/testing.md#independent-expectations Literal source maps and ./lib/message.js or ../exact.js expectations follow alias substitution and emit-path contracts; the rewriter does not compute its own expected answers.
// @evidence contracts/testing.md#distinguishing-cases Owns nil program/AST guards, exact/fallback/index/missing resolution, JS-to-TS lookup, relative/absolute/empty aliases, missing outDir, outside root, MTS/CTS output, wildcard mismatches, optional paths, inferred roots, normalization and declaration/source suffixes.
// @evidence contracts/testing.md#execution-ownership Unit entry TestRewriterHelpersCoverResolutionEdges is selected from test/unit by the utility runner unit overlay. Runs pathsNewRewriter(nil), nil traversal adapters and synthetic resolver/path operations in the Go process; no Program is loaded. The roots of POSIX, a Windows volume and a Windows share are literals, so every system proves all three.
func TestRewriterHelpersCoverResolutionEdges(t *testing.T) {
  if r := pathsNewRewriter(nil); r == nil || len(r.sourceFiles) != 0 {
    t.Fatalf("nil program rewriter mismatch: %#v", r)
  }
  pathsApply(nil, nil)
  pathsApply(&pathsRewriter{}, nil)
  pathsVisitModuleSpecifiers(nil, nil, func(*shimast.Node) {
    t.Fatal("nil node should not be visited")
  })
  if _, ok := pathsModuleSpecifierCall(nil); ok {
    t.Fatal("nil call should not be a module specifier call")
  }

  // The answers are the same below the root of every platform.
  for _, root := range []string{"/work/repo", "C:/work/repo", "//server/share/repo"} {
    requireResolutionEdges(t, root)
  }
}

// requireResolutionEdges runs every helper over one project directory.
func requireResolutionEdges(t *testing.T, root string) {
  t.Helper()
  src := root + "/src"
  out := root + "/dist"
  rewriter := &pathsRewriter{
    basePath: root,
    outDir:   out,
    rootDir:  src,
    patterns: []pathsPathPattern{
      {pattern: "@exact", targets: []string{"src/exact.ts"}},
      {pattern: "@lib/*", targets: []string{"src/lib/*"}},
      {pattern: "@fallback/*", targets: []string{"missing/*", "src/lib/*"}},
      {pattern: "@pkg/*", targets: []string{"src/pkg/*"}},
    },
    sourceFiles: map[string]string{
      src + "/main.ts":           src + "/main.ts",
      src + "/extra.ts":          src + "/extra.ts",
      src + "/lib/message.ts":    src + "/lib/message.ts",
      src + "/exact.ts":          src + "/exact.ts",
      src + "/pkg/tool/index.ts": src + "/pkg/tool/index.ts",
      root + "/outside.ts":       root + "/outside.ts",
    },
  }

  if source, ok := pathsResolveSource(rewriter, "@exact"); !ok || source != src+"/exact.ts" {
    t.Fatalf("exact source mismatch: source=%q ok=%v", source, ok)
  }
  if source, ok := pathsResolveSource(rewriter, "@fallback/message"); !ok || source != src+"/lib/message.ts" {
    t.Fatalf("fallback source mismatch: source=%q ok=%v", source, ok)
  }
  if source, ok := pathsResolveSource(rewriter, "@pkg/tool"); !ok || source != src+"/pkg/tool/index.ts" {
    t.Fatalf("index source mismatch: source=%q ok=%v", source, ok)
  }
  if _, ok := pathsResolveSource(rewriter, "@missing/value"); ok {
    t.Fatal("unexpected missing source resolution")
  }
  if source, ok := pathsLookupSource(rewriter, src+"/lib/message.js"); !ok || source != src+"/lib/message.ts" {
    t.Fatalf("extension lookup mismatch: source=%q ok=%v", source, ok)
  }
  if source, ok := pathsLookupSource(rewriter, src+"/extra"); !ok || source != src+"/extra.ts" {
    t.Fatalf("source extension lookup mismatch: source=%q ok=%v", source, ok)
  }
  if source, ok := pathsLookupSource(rewriter, src+"/pkg/tool"); !ok || source != src+"/pkg/tool/index.ts" {
    t.Fatalf("index lookup mismatch: source=%q ok=%v", source, ok)
  }
  if _, ok := pathsLookupSource(rewriter, src+"/none"); ok {
    t.Fatal("unexpected lookup success")
  }

  if rewritten, ok := pathsRewrite(rewriter, src+"/main.ts", "@lib/message"); !ok || rewritten != "./lib/message.js" {
    t.Fatalf("same-dir rewrite mismatch: rewritten=%q ok=%v", rewritten, ok)
  }
  if rewritten, ok := pathsRewrite(rewriter, src+"/lib/message.ts", "@exact"); !ok || rewritten != "../exact.js" {
    t.Fatalf("parent rewrite mismatch: rewritten=%q ok=%v", rewritten, ok)
  }
  for _, specifier := range []string{"", "./local", "../up", "/absolute", "@missing/value"} {
    if rewritten, ok := pathsRewrite(rewriter, src+"/main.ts", specifier); ok || rewritten != specifier {
      t.Fatalf("unexpected rewrite for %q: rewritten=%q ok=%v", specifier, rewritten, ok)
    }
  }
  noOut := *rewriter
  noOut.outDir = ""
  if rewritten, ok := pathsRewrite(&noOut, src+"/main.ts", "@lib/message"); ok || rewritten != "@lib/message" {
    t.Fatalf("no outDir rewrite mismatch: rewritten=%q ok=%v", rewritten, ok)
  }
  outsideTarget := *rewriter
  outsideTarget.patterns = []pathsPathPattern{{pattern: "@outside", targets: []string{"outside.ts"}}}
  if rewritten, ok := pathsRewrite(&outsideTarget, src+"/main.ts", "@outside"); ok || rewritten != "@outside" {
    t.Fatalf("outside target rewrite mismatch: rewritten=%q ok=%v", rewritten, ok)
  }

  if got := pathsOutputPathForSource(rewriter, src+"/module.mts"); got != out+"/module.mjs" {
    t.Fatalf("mts output mismatch: %q", got)
  }
  if got := pathsOutputPathForSource(rewriter, src+"/module.cts"); got != out+"/module.cjs" {
    t.Fatalf("cts output mismatch: %q", got)
  }
  if got := pathsOutputPathForSource(rewriter, root+"/outside.ts"); got != "" {
    t.Fatalf("outside output mismatch: %q", got)
  }
  if got := pathsOutputPathForSource(&pathsRewriter{}, src+"/main.ts"); got != "" {
    t.Fatalf("empty output config mismatch: %q", got)
  }

  if star, ok := pathsMatchPattern("@lib/*/test", "@lib/a/test"); !ok || star != "a" {
    t.Fatalf("star pattern mismatch: star=%q ok=%v", star, ok)
  }
  if _, ok := pathsMatchPattern("@lib/*/test", "@lib/a/other"); ok {
    t.Fatal("unexpected suffix pattern match")
  }
  if _, ok := pathsMatchPattern("@lib/*/test", "@pkg/a/test"); ok {
    t.Fatal("unexpected prefix pattern match")
  }
  if _, ok := pathsMatchPattern("@exact", "@other"); ok {
    t.Fatal("unexpected exact pattern match")
  }
  if got := pathsPatternPrefixLength("@lib/*/test"); got != len("@lib/") {
    t.Fatalf("wildcard pattern prefix length mismatch: %d", got)
  }
  if got := pathsPatternPrefixLength("@exact"); got != len("@exact") {
    t.Fatalf("exact pattern prefix length mismatch: %d", got)
  }

  if got := pathsOptionalPath("", root); got != "" {
    t.Fatalf("empty optional path mismatch: %q", got)
  }
  if got := pathsOptionalPath(strings.ReplaceAll(src, "/", "\\"), "/elsewhere"); got != src {
    t.Fatalf("absolute optional path mismatch: %q", got)
  }
  if got := pathsOptionalPath("src", root); got != src {
    t.Fatalf("relative optional path mismatch: %q", got)
  }
  if got := pathsCommonSourceDir(nil, "/", shimtspath.CaseSensitive); got != "" {
    t.Fatalf("empty common source dir mismatch: %q", got)
  }
  if got := pathsInferredRootDir(root+"/tsconfig.json", nil, root, shimtspath.CaseSensitive); got != root {
    t.Fatalf("config-anchored root dir mismatch: %q", got)
  }
  if got := pathsInferredRootDir("", []string{src + "/main.ts", src + "/lib/message.ts"}, root, shimtspath.CaseSensitive); got != src {
    t.Fatalf("computed root dir mismatch: %q", got)
  }
  if got := pathsNormalizePath(""); got != "" {
    t.Fatalf("empty normalize mismatch: %q", got)
  }
  if got := pathsNormalizePath(strings.ReplaceAll(root, "/", "\\") + `\src\..\src\main.ts`); got != src+"/main.ts" {
    t.Fatalf("normalize mismatch: %q", got)
  }
  for input, expected := range map[string]string{root + "/": root, "/": "/", "C:/": "C:/", `C:\`: "C:/"} {
    if got := pathsNormalizePath(input); got != expected {
      t.Fatalf("normalize mismatch for %q: %q", input, got)
    }
  }
  for input, expected := range map[string]string{
    "file.d.ts":  "file",
    "file.d.mts": "file",
    "file.d.cts": "file",
    "file.ts":    "file",
    "file.tsx":   "file",
    "file.mts":   "file",
    "file.cts":   "file",
    "file.js":    "file",
    "file.jsx":   "file",
    "file.mjs":   "file",
    "file.cjs":   "file",
    "file.other": "file",
  } {
    if got := pathsStripKnownSourceExtension(input); got != expected {
      t.Fatalf("strip mismatch for %s: %q", input, got)
    }
  }
  if got := pathsReplaceSourceExtension("src/main.ts", ".js"); got != "src/main.js" {
    t.Fatalf("replace extension mismatch: %q", got)
  }
  if pathsEmittedExtension("x.mts", false) != ".mjs" ||
    pathsEmittedExtension("x.mjs", false) != ".mjs" ||
    pathsEmittedExtension("x.cts", false) != ".cjs" ||
    pathsEmittedExtension("x.cjs", false) != ".cjs" ||
    pathsEmittedExtension("x.tsx", true) != ".jsx" ||
    pathsEmittedExtension("x.jsx", true) != ".jsx" ||
    pathsEmittedExtension("x.jsx", false) != ".js" ||
    pathsEmittedExtension("x.ts", false) != ".js" {
    t.Fatal("emitted extension mismatch")
  }
}
