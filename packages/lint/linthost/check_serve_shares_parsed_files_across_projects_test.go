//go:build !js || !wasm

package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "runtime"
  "strings"
  "testing"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestCheckServeSharesParsedFilesAcrossProjects verifies one check-serve
// process serves several projects, each answering what a cold check answers,
// while their Programs share every file parsed under the same options.
//
// A watch kept one resident process per delegated workspace project, and each
// parsed every workspace source it imported again: a monorepo whose packages
// import each other's sources held the same trees once per package. A parsed
// and bound file depends only on its text and parse options, so the
// TypeScript-Go language server shares it among projects.
//
//  1. Check alpha, beta importing alpha's source, and gamma importing it under
//     `jsx: react-jsx`, through one process: each reply equals a cold check,
//     comes from the same process, and runs in its project's directory.
//  2. Require beta to hold alpha's own tree of alpha's source and gamma, whose
//     parse options differ, a tree of its own; all three hold one default
//     library tree.
//  3. Edit alpha's source and update alpha, then beta: both equal cold checks,
//     and beta takes the tree alpha's update parsed.
//  4. Release alpha: its Program is collected, beta still equals a cold check,
//     and a project argv the flag parser rejects fails only its own request.
//
// @evidence contracts/testing.md#behavioral-verification The real request handler of a check-serve process answers each project's line; the replies, compared against cold checks, each Program's SourceFile pointers, the working directory during a request and a weak pointer to a released Program are the observed behavior.
// @evidence contracts/testing.md#independent-expectations A cold check is the oracle for every reply. Sharing follows the compiler's own key: the same text under the same parse options is the same tree, `jsx: react-jsx` changes a module file's parse options and leaves a declaration file's unchanged, and an edited file read by two projects is parsed once.
// @evidence contracts/testing.md#distinguishing-cases Same-option sharing versus a different-option project, the default library shared across both, an update another project takes, release versus a live project, and a rejected argv separate the decisions the server owns. check_serve_reload_keeps_unchanged_files owns reuse across one project's generations.
// @evidence contracts/testing.md#execution-ownership The Go test owns its temporary workspace, restores the working directory through t.Chdir and closes every project.
func TestCheckServeSharesParsedFilesAcrossProjects(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")
  root := t.TempDir()
  t.Chdir(root)
  alpha := filepath.Join(root, "alpha")
  beta := filepath.Join(root, "beta")
  gamma := filepath.Join(root, "gamma")
  alphaSource := filepath.Join(alpha, "src", "index.ts")
  for _, project := range []struct {
    directory string
    options   string
    source    string
  }{
    {alpha, `"strict":true`, "export var alpha = 1;\n"},
    {beta, `"strict":true`, "import { alpha } from \"../../alpha/src/index\";\nexport const beta: number = alpha;\n"},
    {gamma, `"strict":true,"jsx":"react-jsx"`, "import { alpha } from \"../../alpha/src/index\";\nexport const gamma: string = alpha;\n"},
  } {
    writeFile(t, filepath.Join(project.directory, "tsconfig.json"), `{"compilerOptions":{`+project.options+`,"noEmit":true,"skipDefaultLibCheck":true,"lib":["ES2022"]},"files":["src/index.ts"]}`+"\n")
    writeFile(t, filepath.Join(project.directory, "src", "index.ts"), project.source)
    seedLintRules(t, project.directory, map[string]string{"no-var": "error"})
  }
  argv := func(directory string) []string {
    return []string{"--cwd", directory, "--plugins-json", lintManifest(t)}
  }
  // The base options name no process of the fixtures, which would share the
  // libraries in front of the sharing under test.
  base, err := parseSubcommandFlagsWithIO("check-serve", argv(alpha), nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  base.noEmit = true
  projects := newCheckServeProjects(base, root)
  defer projects.close()

  request := func(req serveCheckRequest) serveCheckResponse {
    t.Helper()
    line, err := json.Marshal(req)
    if err != nil {
      t.Fatal(err)
    }
    var out bytes.Buffer
    if err := projects.handle(string(line), json.NewEncoder(&out)); err != nil {
      t.Fatal(err)
    }
    var reply serveCheckResponse
    if err := json.Unmarshal(out.Bytes(), &reply); err != nil {
      t.Fatal(err)
    }
    return reply
  }
  check := func(label, directory string, changed ...string) serveCheckResponse {
    t.Helper()
    reply := request(serveCheckRequest{Project: argv(directory), Changed: changed})
    var out, errOut bytes.Buffer
    code := checkFixture(argv(directory), &out, &errOut)
    if reply.Status != code || reply.Stdout != out.String() || reply.Stderr != errOut.String() {
      t.Fatalf("%s: resident/cold mismatch\nresident=%#v\ncold=(%d,%q,%q)", label, reply, code, out.String(), errOut.String())
    }
    working, err := os.Stat(".")
    if err != nil {
      t.Fatal(err)
    }
    expected, err := os.Stat(directory)
    if err != nil {
      t.Fatal(err)
    }
    if !os.SameFile(working, expected) {
      t.Fatalf("%s: the request ran outside its project's directory", label)
    }
    return reply
  }
  state := func(directory string) *residentCheckState {
    t.Helper()
    project, ok := projects.projects[strings.Join(argv(directory), "\x00")]
    if !ok {
      t.Fatalf("the process holds no project for %s", directory)
    }
    return project.state
  }
  file := func(directory string, match func(string) bool) *shimast.SourceFile {
    t.Helper()
    for _, source := range state(directory).program.tsProgram.SourceFiles() {
      if match(string(source.FileName())) {
        return source
      }
    }
    t.Fatalf("the Program of %s lacks the file", directory)
    return nil
  }
  alphaFile := func(directory string) *shimast.SourceFile {
    t.Helper()
    want := filepath.ToSlash(alphaSource)
    return file(directory, func(name string) bool { return strings.EqualFold(name, want) })
  }
  var library string
  defaultLibrary := func(directory string) *shimast.SourceFile {
    t.Helper()
    return file(directory, func(name string) bool {
      if library == "" && strings.HasPrefix(name, "bundled:///libs/") {
        library = name
      }
      return name == library
    })
  }

  first := check("alpha", alpha)
  if second := check("beta", beta); second.Telemetry.PID != first.Telemetry.PID || second.Telemetry.ProgramLoads != 1 {
    t.Fatalf("beta should load once in alpha's process: %#v versus %#v", second.Telemetry, first.Telemetry)
  }
  check("gamma", gamma)
  if alphaFile(beta) != alphaFile(alpha) {
    t.Fatal("beta parsed alpha's source again under the same parse options")
  }
  if alphaFile(gamma) == alphaFile(alpha) {
    t.Fatal("gamma took a tree parsed under other parse options")
  }
  if defaultLibrary(beta) != defaultLibrary(alpha) || defaultLibrary(gamma) != defaultLibrary(alpha) {
    t.Fatal("a project parsed the default library again")
  }

  writeFile(t, alphaSource, "export var alpha = 2;\nvar later = 3;\nJSON.stringify(later);\n")
  if updated := check("updated alpha", alpha, alphaSource); updated.Telemetry.ProgramUpdates != 1 {
    t.Fatalf("alpha should update its Program: %#v", updated.Telemetry)
  }
  if updated := check("updated beta", beta, alphaSource); updated.Telemetry.ProgramUpdates != 1 {
    t.Fatalf("beta should update its Program: %#v", updated.Telemetry)
  }
  if alphaFile(beta) != alphaFile(alpha) {
    t.Fatal("beta parsed the edited source again instead of taking alpha's tree")
  }

  released := weak.Make(state(alpha).program)
  if reply := request(serveCheckRequest{Project: argv(alpha), Release: true}); reply.Status != 0 {
    t.Fatalf("release failed: %#v", reply)
  }
  if _, ok := projects.projects[strings.Join(argv(alpha), "\x00")]; ok {
    t.Fatal("the released project kept its state")
  }
  runtime.GC()
  if released.Value() != nil {
    t.Fatal("the released Program outlived its release")
  }
  check("beta after release", beta)
  rejectedArgv := []string{"--cwd", gamma, "--checkers=many"}
  if rejected := request(serveCheckRequest{Project: rejectedArgv}); rejected.Status != 2 || !strings.Contains(rejected.Stderr, "invalid project") {
    t.Fatalf("a rejected argv should fail its request: %#v", rejected)
  }
  if _, ok := projects.projects[strings.Join(rejectedArgv, "\x00")]; ok {
    t.Fatal("a rejected argv kept a project")
  }
  check("beta after a rejected argv", beta)
}
