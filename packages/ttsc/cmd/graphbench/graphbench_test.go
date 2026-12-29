package main

import (
  "bytes"
  "encoding/json"
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestSummarizeAndRunReportGraphMetrics verifies deterministic node/edge/coverage
// aggregation and CLI flag, error, nil-program and success paths in graphbench.
//
//  1. Summarize an empty graph (0% coverage, all edge kinds seeded at 0) and a
//     populated graph with external nodes, same-file edges, dangling edges, and
//     cross-file edges (2 of 3 symbol files covered -> 2/3 coverage).
//  2. Run with an invalid flag, a failing loader, a nil-program loader, and a
//     real two-file temporary project verifying the JSON metrics output.
//
// @evidence contracts/testing.md#behavioral-verification Exercises summarize and run directly on authored Graph values and a minimal two-file temporary TypeScript project.
// @evidence contracts/testing.md#independent-expectations Expected counts, seeded edge families, 2/3 fair coverage ratio and exit codes follow the summarize and CLI contracts directly.
// @evidence contracts/testing.md#distinguishing-cases Covers empty vs populated graphs, external vs workspace nodes, intra-file vs cross-file edges, and bad-flag / load-error / nil-program / success CLI exits.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test over t.TempDir with no child processes or benchmarks.
func TestSummarizeAndRunReportGraphMetrics(t *testing.T) {
  empty := summarize(&graph.Graph{Nodes: map[string]*graph.Node{}}, 0)
  if empty.Nodes != 0 || empty.TotalEdges != 0 || empty.Coverage != 0 || empty.EdgeVocabulary != "internal" {
    t.Fatalf("unexpected empty summary: %+v", empty)
  }
  for _, kind := range graph.EdgeKinds() {
    if count, ok := empty.Edges[string(kind)]; !ok || count != 0 {
      t.Fatalf("missing seeded edge kind %q in %+v", kind, empty.Edges)
    }
  }

  sample := &graph.Graph{
    Nodes: map[string]*graph.Node{
      "a":   {ID: "a", File: "src/a.ts"},
      "a2":  {ID: "a2", File: "src/a.ts"},
      "b":   {ID: "b", File: "src/b.ts"},
      "c":   {ID: "c", File: "src/c.ts"},
      "ext": {ID: "ext", File: "node_modules/pkg/index.d.ts", External: true},
    },
    Edges: []*graph.Edge{
      {From: "a", To: "a2", Kind: graph.EdgeValueCall},      // intra-file: ignored for coverage
      {From: "a", To: "b", Kind: graph.EdgeValueCall},       // cross-file: covers a.ts & b.ts
      {From: "a", To: "ext", Kind: graph.EdgeTypeRef},       // external target: not in symbolFiles
      {From: "missing", To: "c", Kind: graph.EdgeValueCall}, // unknown source: ignored
    },
  }
  got := summarize(sample, 3)
  if got.SourceFiles != 3 || got.Nodes != 5 || got.ExternalNodes != 1 || got.TotalEdges != 4 ||
    got.SymbolFiles != 3 || got.CoveredFiles != 2 || got.Coverage != 2.0/3.0 {
    t.Fatalf("unexpected populated summary: %+v", got)
  }

  var stdout, stderr bytes.Buffer
  if code := run([]string{"-unknown-flag"}, &stdout, &stderr, defaultLoadProgram); code != 2 {
    t.Fatalf("bad flag exit = %d, want 2", code)
  }

  stderr.Reset()
  if code := run([]string{"-cwd", "/x"}, &stdout, &stderr, func(string, string) (*driver.Program, error) {
    return nil, errors.New("load boom")
  }); code != 1 || !strings.Contains(stderr.String(), "load boom") {
    t.Fatalf("error loader: code=%d stderr=%q", code, stderr.String())
  }

  stderr.Reset()
  if code := run([]string{"-cwd", "/x"}, &stdout, &stderr, func(string, string) (*driver.Program, error) {
    return nil, nil
  }); code != 1 || !strings.Contains(stderr.String(), "could not load /x/tsconfig.json") {
    t.Fatalf("nil program loader: code=%d stderr=%q", code, stderr.String())
  }

  root := t.TempDir()
  if err := os.WriteFile(filepath.Join(root, "tsconfig.json"), []byte(`{"compilerOptions":{"noLib":true},"files":["a.ts","b.ts"]}`), 0o600); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(root, "b.ts"), []byte("export function helper(): number { return 1; }\n"), 0o600); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(root, "a.ts"), []byte("import { helper } from './b';\nexport const x = helper();\n"), 0o600); err != nil {
    t.Fatal(err)
  }
  stdout.Reset()
  stderr.Reset()
  if code := run([]string{"-cwd", root, "-tsconfig", "tsconfig.json"}, &stdout, &stderr, defaultLoadProgram); code != 0 {
    t.Fatalf("success run failed: code=%d stderr=%q", code, stderr.String())
  }
  var decoded metrics
  if err := json.Unmarshal(bytes.TrimSpace(stdout.Bytes()), &decoded); err != nil {
    t.Fatalf("invalid JSON output %q: %v", stdout.String(), err)
  }
  if decoded.Project != root || decoded.SourceFiles < 2 || decoded.Nodes == 0 || decoded.EdgeVocabulary != "internal" {
    t.Fatalf("unexpected JSON metrics: %+v", decoded)
  }
}
