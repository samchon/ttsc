package graph

import (
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// Verifies the native outline keeps a nested type and excludes function bodies.
//
// 1. Load a single-line function and a function with a multiline type literal.
// 2. Project their declarations directly from the loaded Program.
// 3. Require declarations to keep their parameter and return types and no body.
//
// @evidence contracts/testing.md#behavioral-verification NewDump projects both authored functions using the same Program and production source-text map.
// @evidence contracts/testing.md#independent-expectations The signatures must include the written parameter and return types; the runtime expressions only occur inside the two bodies.
// @evidence contracts/testing.md#distinguishing-cases A simple inline body and a nested type literal before the real body each preserve their full relevant signature.
// @evidence contracts/testing.md#execution-ownership A temporary project and native Program stay in this Go test process. No product binary, installed package or MCP transport starts.
func TestDumpSignaturesKeepNestedTypeLiterals(t *testing.T) {
  t.Setenv(driver.LinkedPluginsEnv, "")
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), fixtureTSConfig)
  writeFile(t, filepath.Join(root, "src", "main.ts"), `export function oneLiner(n: number): number { return n * 2; }
export function withTypeLiteral(options: {
  port: number;
}): Promise<void> {
  return Promise.resolve();
}
`)
  program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("load project: %v %v", err, diagnostics)
  }
  defer program.Close()
  dump, err := NewDump(Build(program), root, "tsconfig.json", nil, SourceTexts(program), DumpOrigin{})
  if err != nil {
    t.Fatal(err)
  }
  signatures := make(map[string]string)
  for _, node := range dump.Nodes {
    signatures[node.ID] = node.Signature
  }
  for _, row := range []struct {
    id, body string
    head     []string
  }{
    {"src/main.ts#oneLiner:function", "return n * 2", []string{"n: number", "): number"}},
    {"src/main.ts#withTypeLiteral:function", "Promise.resolve()", []string{"port: number", "Promise<void>"}},
  } {
    signature := signatures[row.id]
    for _, text := range row.head {
      if !strings.Contains(signature, text) {
        t.Errorf("%s signature %q lost %q", row.id, signature, text)
      }
    }
    if strings.Contains(signature, row.body) {
      t.Errorf("%s included executable body in %q", row.id, signature)
    }
  }
}
