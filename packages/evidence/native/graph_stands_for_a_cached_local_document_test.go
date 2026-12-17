package evidence

import (
  "encoding/json"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/lint/rule"
)

// TestGraphStandsForACachedLocalDocument verifies a cached local Swagger
// document lets the graph stand, and a remote one does not (#2180).
//
// A remote answer can change while every recorded read stays the same, so the
// next cycle must run the graph again. A cached local document cannot.
//
//  1. Check a claim whose Swagger reference is already cached from disk.
//  2. Repeat with no change, and require no new Check.
//  3. Point the reference at a cached remote document and require another Check.
//
// @evidence contracts/testing.md#behavioral-verification graphRule.Check and ReuseProjectState run over a temporary document and the process cache, with no normalizer process.
// @evidence contracts/testing.md#independent-expectations The cache is seeded with the file's bytes; a remote address is a URL.
// @evidence contracts/testing.md#distinguishing-cases A local cache hit stands and a remote cache hit does not.
// @evidence contracts/testing.md#execution-ownership In-process rule over t.TempDir. The normalizer is not started.
func TestGraphStandsForACachedLocalDocument(t *testing.T) {
  isolateSwaggerCache(t)
  g := &residentGraph{t: t, root: linkedPopulationWorkspace(t), sources: map[string]*shimast.SourceFile{}}
  g.write("api.json", swaggerCacheDocument)
  warmSwaggerCache(t, g.root, "api.json")
  g.options = json.RawMessage(`{"claims":[{"type":"typescript","files":["src/**/*.ts"],"symbol":"function","reference":{"type":"swagger","file":"api.json"}}]}`)
  g.source("src/run.ts", "/** @evidence POST:/members Calls it. */\nexport function run(): void {}\n")

  if _, checks, evaluations := g.cycle("the cached document"); checks != 1 || evaluations != 1 {
    t.Fatalf("first check: %d checks, %d evaluations", checks, evaluations)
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
