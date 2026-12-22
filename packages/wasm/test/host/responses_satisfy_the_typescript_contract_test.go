package host_test

import (
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// TestResponsesSatisfyTheTypeScriptContract verifies that the Go side and the
// published TypeScript types of the API describe the same members, requests and
// answers.
//
// Neither compiler sees the other side. A field renamed in Go still compiles in
// both languages and reaches the page as undefined.
//
//  1. Install the API and call each endpoint, for a query with and without a
//     finding.
//  2. Write the member names, requests and answers as typed literals beside the
//     published types, and let the compiler check them.
//  3. Repeat with one renamed, one missing and one mistyped field and require an
//     error for each.
//
// @evidence contracts/testing.md#behavioral-verification The endpoints of host.API answer real requests, and TypeScript-Go checks the exact answers against packages/wasm/src/structures.
// @evidence contracts/testing.md#independent-expectations The TypeScript declarations are the published contract and are written by hand. Assigning a literal to such a type reports missing, excess and mistyped fields, at every depth.
// @evidence contracts/testing.md#distinguishing-cases Every endpoint, a present and an absent node, type and symbol, compiler findings, and a transform. The three broken answers show that the check itself can fail.
// @evidence contracts/testing.md#execution-ownership The compiler runs as a library in the native test process on a temporary project; nothing is built or started.
func TestResponsesSatisfyTheTypeScriptContract(t *testing.T) {
  js := newEngine()
  new(host.Binding).Expose(js, "ttsc", host.Config{Plugins: []host.Plugin{
    invocationPlugin{name: "echo", run: func(*host.PluginInvocation) int { return 0 }},
  }})
  api, err := host.NewAPI(host.Config{})
  if err != nil {
    t.Fatal(err)
  }
  project := writeProject(t, "/** doc */ export const point = { x: 1 };\n")

  var lines []string
  declare := func(typeName string, literal any) {
    data, err := json.Marshal(literal)
    if err != nil {
      t.Fatal(err)
    }
    lines = append(lines, fmt.Sprintf("const v%d: %s = %s;", len(lines), typeName, data))
  }
  members := map[string]bool{}
  for name := range js.globals["ttsc"].(map[string]any) {
    members[name] = true
  }
  declare("Record<keyof ITtscApi, true>", members)
  declare("ITtscVersion", js.call(t, "ttsc", "version"))
  declare(`ReturnType<ITtscApi["plugins"]>`, js.call(t, "ttsc", "plugins"))
  declare("ITtscResult", await(t, js.call(t, "ttsc", "snapshots")).resolved)
  declare(`Parameters<ITtscApi["plugin"]>[0]`, map[string]any{"name": "echo", "command": "run"})

  ask := func(endpoint, answer string, request map[string]any) string {
    response := api.Call(endpoint, options(request))
    if response.Result == "" {
      t.Fatalf("%s(%v) = %#v, want a payload", endpoint, request, response)
    }
    if request != nil {
      declare(fmt.Sprintf("Parameters<ITtscApi[%q]>[0]", endpoint), request)
    }
    declare(answer, json.RawMessage(response.Result))
    return response.Result
  }
  root := map[string]any{"cwd": project, "tsconfig": "tsconfig.json"}
  ask("build", "ITtscCompileResult", root)
  ask("check", "ITtscCompileResult", root)
  ask("transform", "ITtscTransformResult", root)
  var opened host.SnapshotResult
  if err := json.Unmarshal([]byte(ask("snapshot", "ITtscSnapshotResult", root)), &opened); err != nil {
    t.Fatal(err)
  }
  handle := map[string]any{"handle": opened.Handle}
  ask("snapshots", "ITtscSnapshotsResult", nil)
  ask("getSourceFiles", "ITtscSourceFilesResult", handle)
  ask("getSourceFileText", "ITtscSourceFileTextResult", map[string]any{"handle": opened.Handle, "path": "src/index.ts"})
  ask("getDiagnostics", "ITtscFountainDiagnosticsResult", map[string]any{"handle": opened.Handle, "file": "src/broken.ts"})
  for _, position := range []int{strings.Index("/** doc */ export const point", "point"), 1} {
    query := map[string]any{"handle": opened.Handle, "path": "src/index.ts", "position": float64(position)}
    ask("getNodeAtPosition", "ITtscNodeAtPositionResult", query)
    ask("getTypeAtPosition", "ITtscTypeAtPositionResult", query)
    ask("getSymbolAtPosition", "ITtscSymbolAtPositionResult", query)
  }
  ask("releaseSnapshot", "ITtscReleaseSnapshotResult", handle)

  if findings := checkContract(t, lines); len(findings) != 0 {
    t.Errorf("the answers do not satisfy the published types:\n%s", strings.Join(findings, "\n"))
  }
  broken := []string{
    `const renamed: ITtscNodeAtPositionResult = {"node":{"kind":1,"kind_name":"x","pos":0,"end":1}};`,
    `const missing: ITtscResult = {"code":0,"stdout":"","stderr":""};`,
    `const mistyped: ITtscVersion = {"version":1,"commit":"","date":"","go":"","goos":"","goarch":""};`,
  }
  if findings := checkContract(t, broken); len(findings) != len(broken) {
    t.Errorf("broken answers gave %d findings, want %d:\n%s", len(findings), len(broken), strings.Join(findings, "\n"))
  }
}

// checkContract compiles the declarations beside a copy of the published types
// and returns the findings in them.
func checkContract(t *testing.T, declarations []string) []string {
  t.Helper()
  root := t.TempDir()
  structures := filepath.Join("..", "..", "src", "structures")
  entries, err := os.ReadDir(structures)
  if err != nil {
    t.Fatal(err)
  }
  source := strings.Join(declarations, "\n")
  imports := []string{}
  for _, entry := range entries {
    text, err := os.ReadFile(filepath.Join(structures, entry.Name()))
    if err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(filepath.Join(root, entry.Name()), text, 0o644); err != nil {
      t.Fatal(err)
    }
    if name := strings.TrimSuffix(entry.Name(), ".ts"); name != "index" && strings.Contains(source, name) {
      imports = append(imports, fmt.Sprintf("import type { %s } from \"./%s\";", name, name))
    }
  }
  for name, text := range map[string]string{
    "tsconfig.json": `{"compilerOptions":{"strict":true,"module":"esnext","moduleResolution":"bundler","types":[]},"files":["contract.ts"]}`,
    "contract.ts":   strings.Join(imports, "\n") + "\n" + source + "\nexport {};\n",
  } {
    if err := os.WriteFile(filepath.Join(root, name), []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  data, _, err := host.Check(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  var result host.CompileResult
  if err := json.Unmarshal(data, &result); err != nil {
    t.Fatal(err)
  }
  findings := []string{}
  for _, found := range result.Diagnostics {
    file := "project"
    if found.File != nil {
      file = filepath.Base(*found.File)
    }
    findings = append(findings, fmt.Sprintf("%s:%d: %s", file, found.Line, found.MessageText))
  }
  return findings
}
