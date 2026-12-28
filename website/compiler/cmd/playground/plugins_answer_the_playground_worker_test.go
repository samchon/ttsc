package main

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/wasm/host"
  nativecontext "github.com/samchon/typia/packages/typia/native/core/context"
)

// TestTypiaTransformReportsOnTheAuthoredSource verifies the answer that the
// playground Worker writes back into its project and shows in its editor.
//
//  1. Transform a clean source, one with a type error, and one that typia
//     refuses; compare the status, the findings and the rewritten files.
//  2. Turn a typia option on in tsconfig.json, with and without the transform.
//  3. Send commands, flags and a project that the plugin cannot serve.
//
// @evidence contracts/testing.md#behavioral-verification The registered plugin runs through host.API, as the Worker calls it, and rewrites real projects with the installed typia.
// @evidence contracts/testing.md#independent-expectations Positions are measured in the authored text, code 2322 is TypeScript's for an unassignable type, and the refusal text is typia's own for bigint in JSON.
// @evidence contracts/testing.md#distinguishing-cases An empty finding list against a missing one, a compiler finding that must not fail the command, a typia finding that must, comments and multibyte text before the reported call, a file outside the project, options with and without their transform, and each refused request.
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

  for plugins, finite := range map[string]bool{
    ``: false,
    `{"transform":"typia/lib/transform"}`:               false,
    `{"transform":"typia/lib/transform","finite":true}`: true,
    `{"transform":"other/transform","finite":true}`:     false,
  } {
    _, _, files := transform(project(t, clean, plugins))
    if got := strings.Contains(files["src/index.ts"], "Number.isFinite"); got != finite {
      t.Errorf("plugins [%s]: checks finite numbers = %v, want %v", plugins, got, finite)
    }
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
  } {
    response := request(t, "typia", refusal.command, refusal.root, refusal.option)
    if response.Code != 2 || response.Stdout != "" || !strings.Contains(response.Stderr, refusal.message) {
      t.Errorf("%s: %#v, want status 2 and %q", name, response, refusal.message)
    }
  }
}

// TestLintUsesThePlaygroundRulesUnlessGivenOthers verifies the lint answer of a
// project that declares no plugin.
//
//  1. Require the names that both entries register.
//  2. Lint a clean source and one with a finding, with and without a command.
//  3. Turn the rule off through the caller's own payload.
//  4. Write the rules into an absent directory, release them, and fail to write them.
//     Require that no lint run leaves its rules in the temp directory.
//
// @evidence contracts/testing.md#behavioral-verification The registered plugin runs through host.API and the real rule engine lints authored projects.
// @evidence contracts/testing.md#independent-expectations no-var forbids var declarations, and a source without one has no finding; the plugin names are those the Worker sends.
// @evidence contracts/testing.md#distinguishing-cases A finding and a clean source, which also refuses a rule name the engine does not know; the default and a named command; the synthesized and a supplied payload.
// @evidence contracts/testing.md#execution-ownership A native unit; the engine is a library of the test process, and nothing is built or started.
func TestLintUsesThePlaygroundRulesUnlessGivenOthers(t *testing.T) {
  names := []string{}
  for _, plugin := range playgroundPlugins() {
    names = append(names, plugin.Name())
  }
  if want := []string{"@ttsc/lint", "typia"}; !slices.Equal(names, want) {
    t.Fatalf("plugins = %q, want %q", names, want)
  }

  temp := filepath.Join(t.TempDir(), "absent", "tmp")
  separate := []string{"--plugins-json", "[]"}
  if got, release, err := ensureLintConfig(separate, temp); err != nil || !slices.Equal(got, separate) {
    t.Fatalf("a supplied payload became %q, %v", got, err)
  } else {
    release()
  }
  if _, err := os.Stat(temp); !os.IsNotExist(err) {
    t.Fatalf("a supplied payload wrote rules: %v", err)
  }
  _, release, err := ensureLintConfig(nil, temp)
  if err != nil {
    t.Fatal(err)
  }
  count := func() int {
    entries, err := os.ReadDir(temp)
    if err != nil {
      t.Fatal(err)
    }
    return len(entries)
  }
  if count() != 1 {
    t.Fatalf("%d entries hold the rules, want 1", count())
  }
  if release(); count() != 0 {
    t.Fatalf("%d entries survive the run", count())
  }

  clean := project(t, "export const value = 1;\n", "")
  finding := project(t, "export var value = 1;\n", "")
  var stdout, stderr bytes.Buffer
  code := runLint(&host.PluginInvocation{Stdout: &stdout, Stderr: &stderr}, filepath.Join(clean, "tsconfig.json"))
  if code != 2 || stdout.Len() != 0 || !strings.HasPrefix(stderr.String(), "@ttsc/lint: write the playground rules: ") {
    t.Fatalf("rules that cannot be written: status %d, stdout %q, stderr %q", code, stdout.String(), stderr.String())
  }
  own := filepath.Join(finding, "own.json")
  if err := os.WriteFile(own, []byte(`{"rules":{"no-var":"off"}}`), 0o644); err != nil {
    t.Fatal(err)
  }
  payload, err := json.Marshal([]map[string]any{{
    "name": "@ttsc/lint", "stage": "check", "config": map[string]any{"configFile": own},
  }})
  if err != nil {
    t.Fatal(err)
  }
  silent := host.Option{Name: "plugins-json", Value: string(payload)}
  written := func() []string {
    entries, err := filepath.Glob(filepath.Join(os.TempDir(), "ttsc-playground-lint-*"))
    if err != nil {
      t.Fatal(err)
    }
    return entries
  }
  before := written()
  for _, command := range []string{"check", ""} {
    for _, row := range []struct {
      root    string
      options []host.Option
      found   bool
    }{
      {clean, nil, false},
      {finding, nil, true},
      {finding, []host.Option{silent}, false},
    } {
      response := request(t, "@ttsc/lint", command, row.root, row.options...)
      if row.found {
        if response.Code == 0 || !strings.Contains(response.Stderr, "no-var") {
          t.Errorf("command %q: %#v, want a no-var finding", command, response)
        }
      } else if response.Code != 0 || response.Stderr != "" {
        t.Errorf("command %q: %#v, want no finding", command, response)
      }
    }
  }
  if after := written(); !slices.Equal(after, before) {
    t.Errorf("a lint run leaves its rules behind: %q, was %q", after, before)
  }
}

// TestLintSharesTheFilesOfItsAPI verifies that a lint request loads its project
// over the files earlier requests parsed, because the Worker sends one for every
// pause in typing (samchon/ttsc#2806).
//
//  1. Lint a project, and lint it again after an edit.
//  2. Load the project after each over the files of the same API.
//  3. Require that the load parses nothing, since the lint request left all.
//
// @evidence contracts/testing.md#behavioral-verification The registered plugin runs through host.API, and the driver counts what the next Program of that API still has to parse.
// @evidence contracts/testing.md#independent-expectations A Program over files that are all shared parses none; the finding proves that the edited text was linted.
// @evidence contracts/testing.md#distinguishing-cases A plugin that starts from files of its own leaves every file to parse after the first request and the edited one after the second.
// @evidence contracts/testing.md#execution-ownership A native unit; the engine is a library of the test process, and nothing is built or started.
func TestLintSharesTheFilesOfItsAPI(t *testing.T) {
  plugin := &watchedLint{}
  api, err := host.NewAPI(host.Config{Plugins: []host.Plugin{plugin}})
  if err != nil {
    t.Fatal(err)
  }
  root := project(t, "export const value = 1;\n", "")
  for _, row := range []struct {
    source string
    found  bool
  }{
    {"export const value = 1;\n", false},
    {"export var value = 1;\n", true},
  } {
    if err := os.WriteFile(filepath.Join(root, "src", "index.ts"), []byte(row.source), 0o644); err != nil {
      t.Fatal(err)
    }
    response := api.Call("plugin", host.Options{
      {Name: "name", Value: plugin.Name()},
      {Name: "cwd", Value: root},
      {Name: "tsconfig", Value: "tsconfig.json"},
    })
    if found := strings.Contains(response.Stderr, "no-var"); found != row.found {
      t.Fatalf("%q: %#v, want a finding = %v", row.source, response, row.found)
    }
    prog, _, err := plugin.files.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{CountParses: true, ReadOnly: true})
    if err != nil {
      t.Fatal(err)
    }
    if parsed := prog.ParsedFiles(); parsed != 0 {
      t.Errorf("%q: the lint request left %d files to parse, want none", row.source, parsed)
    }
    _ = prog.Close()
  }
}

// watchedLint is the lint plugin with the files its API gave it.
type watchedLint struct {
  lintPlugin
  files *host.ParsedFiles
}

func (plugin *watchedLint) Run(invocation *host.PluginInvocation) int {
  plugin.files = invocation.Files
  return plugin.lintPlugin.Run(invocation)
}

// request calls a registered plugin as the Worker does.
func request(t *testing.T, name, command, root string, extra ...host.Option) host.Response {
  t.Helper()
  api, err := host.NewAPI(host.Config{Plugins: playgroundPlugins()})
  if err != nil {
    t.Fatal(err)
  }
  options := host.Options{
    {Name: "name", Value: name},
    {Name: "cwd", Value: root},
    {Name: "tsconfig", Value: "tsconfig.json"},
  }
  if command != "" {
    options = append(options, host.Option{Name: "command", Value: command})
  }
  return api.Call("plugin", append(options, extra...))
}

// project writes a project of src/index.ts, and of one file outside its root,
// which resolves typia from the website's installation.
func project(t *testing.T, source, plugins string) string {
  t.Helper()
  typia, err := filepath.EvalSymlinks(filepath.Join("..", "..", "..", "node_modules", "typia"))
  if err != nil {
    t.Fatal(err)
  }
  if typia, err = filepath.Abs(typia); err != nil {
    t.Fatal(err)
  }
  parent := t.TempDir()
  root := filepath.Join(parent, "project")
  config, err := json.Marshal(map[string]any{
    "compilerOptions": map[string]any{
      "target": "ES2022", "module": "esnext", "moduleResolution": "bundler",
      "strict": true, "skipLibCheck": true, "types": []string{},
      "paths":   map[string]any{"typia": []string{filepath.ToSlash(filepath.Join(typia, "lib", "index.d.ts"))}},
      "plugins": json.RawMessage("[" + plugins + "]"),
    },
    "files": []string{"src/index.ts", "../outside.ts"},
  })
  if err != nil {
    t.Fatal(err)
  }
  if err := os.MkdirAll(filepath.Join(root, "src"), 0o755); err != nil {
    t.Fatal(err)
  }
  for name, text := range map[string]string{
    "tsconfig.json": string(config),
    "src/index.ts":  source,
    "../outside.ts": "export const outside = 1;\n",
  } {
    if err := os.WriteFile(filepath.Join(root, filepath.FromSlash(name)), []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  return root
}
