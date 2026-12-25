package main

import (
  "encoding/json"
  "os"
  "path/filepath"
  "slices"
  "testing"
)

// writeGraphFile writes content to path under a fixture project, creating parent
// directories as needed. The calling test then runs beside others, unless it
// called runAlone.
func writeGraphFile(t *testing.T, path, content string) {
  t.Helper()
  runBesideOthers(t)
  if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
    t.Fatal(err)
  }
}

// TestRunDumpPrintsTheGraphAsJSON verifies command preparation streams the graph envelope to stdout.
//
// This source case exercises the actual dump grammar, compiler and serializer.
// Its helper supplies the leading dump word; installed launcher controls retain
// the separate top-level dispatcher and native process connection.
//
// 1. Write two functions with an authored call in an owned project.
// 2. Call prepareDumpCommand through the source helper and capture encoding.
// 3. Require status zero, both function nodes and their call edge under the raw wire keys.
//
// @evidence contracts/testing.md#behavioral-verification The real prepareDumpCommand and encode operations return zero and stream parseable graph JSON holding both authored functions and the call between them. This helper does not execute top-level dispatch.
// @evidence contracts/testing.md#independent-expectations The literal fixture declares main and helper and one call, so the document must hold the ids src/main.ts#main:function and src/main.ts#helper:function and a calls edge from the first to the second. The keys id, from, to and kind are read raw, not through the producer's struct tags.
// @evidence contracts/testing.md#distinguishing-cases A successful loaded project contrasts malformed invocation/load cases elsewhere; the authored facts under raw wire keys distinguish this project's graph from an unrelated or legacy document.
// @evidence contracts/testing.md#execution-ownership This Go source-unit entry calls runSourceDumpCommand, which supplies dump and delegates to actual prepareDumpCommand/encode with empty ignore membership. The installed-launcher E2E case_ttscgraph_installed_launcher_preserves_argument_boundary retains real bin/native dispatch; this unit builds or starts no native product.
func TestRunDumpPrintsTheGraphAsJSON(t *testing.T) {
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {
    "target": "ES2022",
    "module": "commonjs",
    "strict": true,
    "rootDir": "src",
    "outDir": "dist"
  },
  "files": ["src/main.ts"]
}
`)
  writeGraphFile(t, filepath.Join(root, "src", "main.ts"), `export function helper(): void {}
export function main(): void {
  helper();
}
`)

  code, output, diagnostics := runSourceDumpCommand([]string{"dump", "--cwd", root, "--tsconfig", "tsconfig.json"})
  if code != 0 {
    t.Fatalf("run dump exit = %d, want 0; stderr:\n%s", code, diagnostics)
  }

  var dump struct {
    Nodes []map[string]any `json:"nodes"`
    Edges []map[string]any `json:"edges"`
  }
  if err := json.Unmarshal([]byte(output), &dump); err != nil {
    t.Fatalf("dump output is not valid JSON: %v\n%s", err, output)
  }
  caller, callee := "src/main.ts#main:function", "src/main.ts#helper:function"
  for _, id := range []string{caller, callee} {
    if !slices.ContainsFunc(dump.Nodes, func(node map[string]any) bool { return node["id"] == id }) {
      t.Fatalf("dump omitted node %s:\n%s", id, output)
    }
  }
  if !slices.ContainsFunc(dump.Edges, func(edge map[string]any) bool {
    return edge["from"] == caller && edge["to"] == callee && edge["kind"] == "calls"
  }) {
    t.Fatalf("dump omitted the call of helper by main:\n%s", output)
  }
}
