package main

import (
  "encoding/json"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/wasm/host"
  nativecontext "github.com/samchon/typia/packages/typia/native/core/context"
)

// TestTypiaTransformReportsOnTheAuthoredSource verifies the answer that the
// playground Worker writes back into its project and shows in its editor.
//
//  1. Transform a clean source, one with a type error, and one that typia
//     refuses; compare the status, the findings and the rewritten files.
//  2. Set typia options in tsconfig.json, omit them, set them for another
//     plugin (#3970), and leave out all compiler options.
//  3. Send commands, flags and projects that the plugin cannot serve.
//
// @evidence contracts/testing.md#behavioral-verification The registered plugin runs through host.API, as the Worker calls it, and rewrites real projects with the installed typia.
// @evidence contracts/testing.md#independent-expectations Positions are measured in the authored text, code 2322 is TypeScript's for an unassignable type, and the refusal text is typia's own for bigint in JSON.
// @evidence contracts/testing.md#distinguishing-cases An empty finding list against a missing one, a compiler finding that must not fail the command, a typia finding that must, comments and multibyte text before the reported call, a file outside the project, an omitted option against a true and a false one, options of another plugin alone and beside typia, and each refused request.
// @evidence contracts/testing.md#execution-ownership A native unit; the compiler and typia are libraries of the test process, and nothing is built or started.
func TestTypiaTransformReportsOnTheAuthoredSource(t *testing.T) {
  const clean = "import typia from \"typia\";\n" +
    "export const is = (input: unknown): boolean => typia.is<{ id: number }>(input);\n"
  const mistyped = clean + "export const wrong: number = \"text\";\n"
  const call = "typia.json.stringify<{ value: bigint }>({ value: 1n })"
  const refused = mistyped + "// 한글\nexport const text = /* 이유 */ " + call + ";\n"

  type finding struct {
    File        *string `json:"file"`
    Category    string  `json:"category"`
    Code        any     `json:"code"`
    Start       *int    `json:"start"`
    Length      *int    `json:"length"`
    Line        int     `json:"line"`
    Character   int     `json:"character"`
    MessageText string  `json:"messageText"`
  }
  transform := func(root string) (host.Response, []finding, map[string]string) {
    t.Helper()
    response := request(t, "typia", "transform", root)
    var answer struct {
      Diagnostics *[]finding        `json:"diagnostics"`
      TypeScript  map[string]string `json:"typescript"`
    }
    if err := json.Unmarshal([]byte(response.Stdout), &answer); err != nil {
      t.Fatalf("%v in %#v", err, response)
    }
    if answer.Diagnostics == nil {
      t.Fatalf("the findings are missing: %s", response.Stdout)
    }
    if keys := len(answer.TypeScript); keys != 1 || answer.TypeScript["src/index.ts"] == "" {
      t.Fatalf("rewritten files = %#v, want only src/index.ts", answer.TypeScript)
    }
    if text := answer.TypeScript["src/index.ts"]; strings.Contains(text, "typia.is<") || !strings.Contains(text, `"number" === typeof`) {
      t.Fatalf("the source is not rewritten:\n%s", text)
    }
    return response, *answer.Diagnostics, answer.TypeScript
  }

  for _, row := range []struct {
    source string
    status int
    codes  []any
  }{
    {clean, 0, []any{}},
    {mistyped, 0, []any{2322.0}},
    {refused, 3, []any{2322.0, "typia.json.stringify"}},
  } {
    root := project(t, row.source, "")
    response, findings, _ := transform(root)
    codes := []any{}
    for _, found := range findings {
      codes = append(codes, found.Code)
      if found.Category != "error" || found.File == nil || !strings.HasSuffix(*found.File, "src/index.ts") {
        t.Errorf("finding %#v does not name an error in the source", found)
      }
    }
    if response.Code != row.status || response.Stderr != "" || !slices.Equal(codes, row.codes) {
      t.Errorf("status %d, stderr %q and codes %v, want %d and %v", response.Code, response.Stderr, codes, row.status, row.codes)
    }
    if row.status == 0 {
      continue
    }
    last := findings[len(findings)-1]
    start := strings.Index(row.source, call)
    if last.Start == nil || *last.Start != start || last.Length == nil || *last.Length != len(call) {
      t.Errorf("span = %v %v, want %d %d", last.Start, last.Length, start, len(call))
    }
    line := strings.Count(row.source[:start], "\n") + 1
    column := start - strings.LastIndex(row.source[:start], "\n")
    if last.Line != line || last.Character != column {
      t.Errorf("position = %d:%d, want %d:%d", last.Line, last.Character, line, column)
    }
    if !strings.Contains(last.MessageText, "JSON does not support bigint type.") {
      t.Errorf("message = %q", last.MessageText)
    }
  }

  // Reports without a place still say what failed.
  for _, reported := range []*nativecontext.ITypiaDiagnostic{nil, {}} {
    if got := newTypiaTransformDiag(reported); got != (typiaTransformDiag{Code: "typia", Message: "typia transform error"}) {
      t.Errorf("an empty report became %#v", got)
    }
  }

  const exact = "import typia from \"typia\";\n" +
    "export const is = (input: unknown): boolean => typia.equals<{ id: number }>(input);\n"
  for _, row := range []struct {
    plugins   string
    finite    bool
    undefined bool
  }{
    {``, false, true},
    {`{"transform":"typia/lib/transform"}`, false, true},
    {`{"transform":"typia/lib/transform","undefined":true}`, false, true},
    {`{"transform":"typia/lib/transform","undefined":false}`, false, false},
    {`{"transform":"typia/lib/transform","finite":true}`, true, true},
    {`{"transform":"other/transform","finite":true,"undefined":false}`, false, true},
    {`{"transform":"other/transform","finite":true},{"transform":"typia/lib/transform"}`, false, true},
  } {
    _, _, files := transform(project(t, exact, row.plugins))
    text := files["src/index.ts"]
    if got := strings.Contains(text, "Number.isFinite"); got != row.finite {
      t.Errorf("plugins [%s]: checks finite numbers = %v, want %v", row.plugins, got, row.finite)
    }
    if got := strings.Contains(text, "undefined === value"); got != row.undefined {
      t.Errorf("plugins [%s]: admits an undefined member = %v, want %v", row.plugins, got, row.undefined)
    }
  }

  // A configuration does not have to hold compiler options.
  plain := project(t, "export const value = 1;\n", "")
  if err := os.WriteFile(filepath.Join(plain, "tsconfig.json"), []byte(`{"files":["src/index.ts"]}`), 0o644); err != nil {
    t.Fatal(err)
  }
  if response := request(t, "typia", "transform", plain); response.Code != 0 || response.Stderr != "" ||
    !strings.Contains(response.Stdout, `"src/index.ts":"export const value = 1;`) {
    t.Errorf("no compiler options: %#v, want the source as it stands", response)
  }

  root := project(t, clean, "")
  for name, refusal := range map[string]struct {
    command string
    root    string
    option  host.Option
    message string
  }{
    "a command":  {"build", root, host.Option{Name: "output", Value: "ts"}, `typia: unknown command "build"`},
    "an output":  {"transform", root, host.Option{Name: "output", Value: "js"}, `unknown --output value "js"`},
    "a flag":     {"transform", root, host.Option{Name: "unknown", Value: "x"}, "flag provided but not defined: -unknown"},
    "no project": {"transform", t.TempDir(), host.Option{Name: "output", Value: "ts"}, "tsconfig.json"},
    "no number":  {"transform", project(t, clean, `{"transform":"typia/lib/transform","finite":1e999}`), host.Option{Name: "output", Value: "ts"}, "typia transform: plugin options: "},
  } {
    response := request(t, "typia", refusal.command, refusal.root, refusal.option)
    if response.Code != 2 || response.Stdout != "" || !strings.Contains(response.Stderr, refusal.message) {
      t.Errorf("%s: %#v, want status 2 and %q", name, response, refusal.message)
    }
  }
}
