// Command automovie-cost isolates the cost of lending the same five resident
// Programs to lint. The watch transcript supplies the project list. No typia
// host, launcher watch tree or file event transport runs in this experiment.
package main

import (
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "runtime"
  "runtime/pprof"
  "time"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  // The ordinary AutoMovie host links the Evidence contributor for its rules.
  _ "github.com/samchon/ttsc/packages/evidence/native"
  "github.com/samchon/ttsc/packages/lint/linthost"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

type project struct {
  config  string
  session *driver.Session
  lint    *linthost.LoadedProgramCheckState
  args    []string
}

type cycle struct {
  CompilerMs float64
  LintMs     float64
  Findings   int
  Errors     []int32
  Files      []int
}

func elapsed(start time.Time) float64 {
  return float64(time.Since(start)) / float64(time.Millisecond)
}

func (p project) check(result *cycle, start time.Time) {
  program := p.session.Program()
  for _, diagnostic := range program.Diagnostics() {
    if diagnostic.IsError() {
      result.Errors = append(result.Errors, diagnostic.Code)
    }
  }
  result.CompilerMs += elapsed(start)
  result.Files = append(result.Files, len(program.TSProgram.SourceFiles()))
  if p.lint == nil {
    return
  }
  start = time.Now()
  lint, err := p.lint.CheckLoadedProgram(program.TSProgram, program.ParsedConfig, program.Checker, program.FS, p.args, linthost.LoadedProgramHistory{Declarations: program.MovedDeclarations})
  if err != nil {
    panic(fmt.Errorf("%s: %w", p.config, err))
  }
  if len(lint.UnknownRules) != 0 {
    panic(fmt.Sprintf("%s: unknown rules %v", p.config, lint.UnknownRules))
  }
  result.LintMs += elapsed(start)
  result.Findings += len(lint.Diagnostics)
}

// Forced collections are confined to a separate, untimed replay.
func capture(directory, phase string) {
  if directory == "" {
    return
  }
  file, err := os.Create(filepath.Join(directory, phase+".heap.pb.gz"))
  if err != nil {
    panic(err)
  }
  runtime.GC()
  if err := pprof.WriteHeapProfile(file); err != nil {
    panic(err)
  }
  if err := file.Close(); err != nil {
    panic(err)
  }
}

func main() {
  mode, profiles, configs := os.Args[1], os.Args[2], os.Args[3:]
  options := driver.LoadProgramOptions{
    ForceNoEmit: true, IncrementalDiagnostics: true, Checkers: 1,
    ParsedFiles: shimcompiler.NewParsedFileCache(),
  }
  var projects []project
  var cold, edit, revert cycle
  // An empty manifest selects lint's empty rule resolver while retaining
  // its engine, workspace selection, checker and input observation paths.
  manifest := "[]"
  if mode == "normal" {
    manifest = `[{"name":"@ttsc/lint","stage":"check","config":{}}]`
  }
  for _, config := range configs {
    cwd := filepath.Dir(config)
    start := time.Now()
    session, diagnostics, err := driver.NewSession(cwd, config, options)
    if err != nil || session == nil || len(diagnostics) != 0 {
      panic(fmt.Sprintf("%s: %v %v", config, err, diagnostics))
    }
    defer session.Close()
    p := project{config: config, session: session}
    if mode != "compiler" {
      // Match a resident registration. The edit and revert must see this
      // project's validated rules, file results and workspace discovery.
      p.lint = &linthost.LoadedProgramCheckState{}
      p.args = []string{"--cwd", cwd, "--tsconfig", config, "--plugins-json", manifest, "--workspace-projects"}
    }
    p.check(&cold, start)
    projects = append(projects, p)
  }
  root := projects[0]
  target := filepath.Join(filepath.Dir(root.config), "src", "index.ts")
  original, found := root.session.SourceText(target)
  if !found {
    panic(target)
  }
  fmt.Println("idle")
  time.Sleep(10 * time.Second)
  capture(profiles, "idle")
  fmt.Println("editing")
  start := time.Now()
  root.session.Apply(target, original+"\nexport const ttscWatchExperimentProbe: number = \"ttsc watch experiment\";\n")
  capture(profiles, "edit")
  root.check(&edit, start)
  start = time.Now()
  root.session.Apply(target, original)
  root.check(&revert, start)
  runtime.KeepAlive(projects)
  if err := json.NewEncoder(os.Stdout).Encode(map[string]any{
    "programs": len(projects), "cold": cold, "edit": edit, "revert": revert,
  }); err != nil {
    panic(err)
  }
}
