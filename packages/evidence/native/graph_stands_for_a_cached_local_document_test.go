package evidence

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/lint/rule"
)

// TestGraphStandsForACachedLocalDocument verifies a local Swagger document lets
// the graph stand, missing or cached, and a remote one does not (#2180).
//
// A remote answer can change while every recorded read stays the same, so the
// next cycle must run the graph again. A cached local document cannot, and one
// that was never generated cannot either: its absence is a recorded read.
//
//  1. Check a claim whose Swagger document is missing, and repeat.
//  2. Write the document with its operations cached, and repeat again.
//  3. Point the reference at a cached remote document and require another Check.
//
// @evidence contracts/testing.md#behavioral-verification graphRule.Check and ReuseProjectState run over a temporary document and the process cache, with no normalizer process.
// @evidence contracts/testing.md#independent-expectations The cache is seeded with the file's bytes; a remote address is a URL.
// @evidence contracts/testing.md#distinguishing-cases A missing document and a local cache hit stand, the document's appearance ends the first, and a remote cache hit never stands.
// @evidence contracts/testing.md#execution-ownership In-process rule over t.TempDir. The normalizer is not started: TTSC_NODE_BINARY names no executable.
func TestGraphStandsForACachedLocalDocument(t *testing.T) {
  isolateSwaggerCache(t)
  t.Setenv("TTSC_NODE_BINARY", filepath.Join(t.TempDir(), "node-that-does-not-exist"))
  g := &residentGraph{t: t, root: linkedPopulationWorkspace(t), sources: map[string]*shimast.SourceFile{}}
  g.options = json.RawMessage(`{"claims":[{"type":"typescript","files":["src/**/*.ts"],"symbol":"function","reference":{"type":"swagger","file":"api.json"}}]}`)
  g.source("src/run.ts", "/** @evidence POST:/members Calls it. */\nexport function run(): void {}\n")

  if messages, checks, _ := g.cycle("a missing document"); checks != 1 || !strings.Contains(messages, "could not normalize Swagger source 'api.json'") {
    t.Fatalf("missing document: %d checks\n%s", checks, messages)
  }
  if _, checks, _ := g.cycle("the document still missing"); checks != 0 {
    t.Fatalf("a document that stayed missing ran %d checks", checks)
  }

  g.write("api.json", swaggerCacheDocument)
  warmSwaggerCache(t, g.root, "api.json")
  if messages, checks, evaluations := g.cycle("the cached document"); checks != 1 || evaluations != 1 || messages != "" {
    t.Fatalf("first check: %d checks, %d evaluations\n%s", checks, evaluations, messages)
  }
  if _, checks, evaluations := g.cycle("no change"); checks != 0 || evaluations != 0 {
    t.Fatalf("a cached local document ran %d checks and %d evaluations", checks, evaluations)
  }

  const remote = "https://example.com/openapi.json"
  swaggerRemoteDocuments.store(remote, swaggerDocumentOutcome{
    Operations: []swaggerOperation{{Method: "get", Path: "/members"}},
  })
  g.options = json.RawMessage(`{"claims":[{"type":"typescript","files":["src/**/*.ts"],"symbol":"function","reference":{"type":"swagger","file":"` + remote + `"}}]}`)
  g.reporter = nil
  if _, checks, _ := g.cycle("a remote document"); checks != 1 {
    t.Fatalf("remote document checks = %d, want 1", checks)
  }
  if _, checks, _ := g.cycle("the remote document again"); checks != 1 {
    t.Fatalf("a remote document stood: checks = %d", checks)
  }
  if next, ok := (graphRule{}).ReuseProjectState(g.reporter.state, rule.ProjectSourceChanges{}); ok || next != nil {
    t.Fatal("a remote document was reusable")
  }
}
