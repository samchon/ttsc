package driver_test

import (
  "context"
  "path/filepath"
  "reflect"
  "strings"
  "sync/atomic"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestOneShotCheckPoolsCheckers verifies that only a one-shot check without
// output runs on several checkers, that it answers what one checker answers, and
// that whatever needs a single checker refuses it.
//
// Type identity ends at a checker: a type read from another file's checker is
// `any` or a stranger. A pool is therefore right only where nothing but the
// compiler's own diagnostics and no output depends on it.
//
//  1. Load eight files, two of them with aliases that index into each other,
//     as a pooled check and as the same check with one checker.
//  2. Require the same alias types, never `any`, and the same graph.
//  3. Require the pooled Program to refuse a declaration digest and a resident
//     session, and the other to give both.
//  4. Drop each condition of the pool in turn, and require one checker.
//  5. Ask for two checkers, and require two, and only the build information as
//     output.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram and NewSession load real Programs; the live checkers are counted, and types, graph, digest, session and output are read from them.
// @evidence contracts/testing.md#independent-expectations The authored aliases are the literal "alpha", noEmit with incremental writes its build information alone, and one row names each condition of the pool.
// @evidence contracts/testing.md#distinguishing-cases The unset and another value of the marker, one thread, an emit by default and by force, a linked check and a resident session each miss one condition while more checkers are asked for.
// @evidence contracts/testing.md#execution-ownership This Go unit loads its Programs in process over one temporary project. It stays sequential because the marker is an environment variable.
func TestOneShotCheckPoolsCheckers(t *testing.T) {
  runAlone(t)
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "target": "es2022",
    "module": "commonjs",
    "strict": true,
    "types": [],
    "outDir": "dist"
  },
  "include": ["src"]
}
`)
  writeProjectFile(t, root, "check.json", `{"extends":"./tsconfig.json","compilerOptions":{"noEmit":true,"incremental":true,"tsBuildInfoFile":"out/check.tsbuildinfo"}}`)
  writeProjectFile(t, root, "src/f1.ts", "import type { B } from \"./f4\";\nexport type A = { next: B[\"value\"]; tag: \"alpha\" };\nexport type AResolved = A[\"next\"];\n")
  writeProjectFile(t, root, "src/f4.ts", "import type { A } from \"./f1\";\nexport type B = { value: A[\"tag\"]; count: number };\nexport type BResolved = B[\"value\"];\n")
  for _, name := range []string{"f2", "f3", "f5", "f6", "f7", "f8"} {
    writeProjectFile(t, root, "src/"+name+".ts", "export interface Pad { id: number }\nexport const "+name+": Pad = { id: 1 };\n")
  }
  load := func(marker, config string, options driver.LoadProgramOptions) *driver.Program {
    t.Helper()
    t.Setenv(shimcompiler.BatchEnv, marker)
    program, diagnostics, err := driver.LoadProgram(root, config, options)
    if err != nil || len(diagnostics) != 0 || program == nil {
      t.Fatalf("load: %v %v", err, diagnostics)
    }
    t.Cleanup(func() { _ = program.Close() })
    return program
  }

  pooledFiles, singleFiles := driver.NewOverlayFS(driver.DefaultFS()), driver.NewOverlayFS(driver.DefaultFS())
  pooled := load("1", "tsconfig.json", driver.LoadProgramOptions{ForceNoEmit: true, FS: pooledFiles})
  single := load("0", "tsconfig.json", driver.LoadProgramOptions{ForceNoEmit: true, FS: singleFiles, Checkers: 4})
  if count, used := liveCheckerPoolSize(pooled.TSProgram), distinctFileCheckerCount(pooled.TSProgram); count <= 1 || used <= 1 {
    t.Fatalf("the check has %d checkers and uses %d", count, used)
  }
  if count := liveCheckerPoolSize(single.TSProgram); count != 1 {
    t.Fatalf("a load without the marker has %d checkers", count)
  }
  for _, program := range []*driver.Program{pooled, single} {
    if diagnostics := program.Diagnostics(); len(diagnostics) != 0 {
      t.Fatalf("the check found %v", diagnostics)
    }
  }
  got, want := readAliasTypes(t, pooled, root), readAliasTypes(t, single, root)
  if !reflect.DeepEqual(got, want) || got["AResolved"] != `"alpha"` || got["BResolved"] != `"alpha"` || strings.Contains(got["A"]+got["B"], "any") {
    t.Errorf("the pooled check reads %q, one checker reads %q", got, want)
  }
  if got, want := driver.NewTransformGraph(pooled, root), driver.NewTransformGraph(single, root); !reflect.DeepEqual(got, want) {
    t.Errorf("the pooled check has the graph %+v, one checker has %+v", got, want)
  }

  source := filepath.Join(root, "src", "f1.ts")
  if digest, err := pooled.DeclarationShapeDigest(pooled.SourceFile(source)); err == nil || digest != "" || !strings.Contains(err.Error(), "a pooled Program checked files on several checkers") {
    t.Errorf("a pooled Program gave the digest %q, %v", digest, err)
  }
  if digest, err := single.DeclarationShapeDigest(single.SourceFile(source)); err != nil || digest == "" {
    t.Errorf("one checker gave the digest %q, %v", digest, err)
  }
  refusal := func() (refusal any) {
    defer func() { refusal = recover() }()
    driver.NewSessionFromProgram(root, pooledFiles, pooled)
    return nil
  }()
  if message, ok := refusal.(string); !ok || !strings.Contains(message, "a resident session's diagnostics must come from the checker its reads use") {
    t.Errorf("a session over a pooled Program answered %v", refusal)
  }
  if session := driver.NewSessionFromProgram(root, singleFiles, single); session.Program() != single {
    t.Error("a session does not hold the Program it was given")
  }

  for _, row := range []struct {
    name, marker, config string
    options              driver.LoadProgramOptions
    linkedCheck          string
  }{
    {name: "an unset marker", config: "check.json"},
    {name: "one thread", marker: "1", config: "check.json", options: driver.LoadProgramOptions{SingleThreaded: true}},
    {name: "an emit", marker: "1", config: "tsconfig.json"},
    {name: "a forced emit", marker: "1", config: "check.json", options: driver.LoadProgramOptions{ForceEmit: true}},
    {name: "a linked check", marker: "1", config: "check.json", options: driver.LoadProgramOptions{LinkedPlugins: linkedPlugins()}, linkedCheck: "1"},
  } {
    t.Setenv("TTSC_LINKED_CHECK_DIAGNOSTICS", row.linkedCheck)
    row.options.Checkers = 4
    program := load(row.marker, row.config, row.options)
    if count := liveCheckerPoolSize(program.TSProgram); count != 1 {
      t.Errorf("%s: the load has %d checkers", row.name, count)
    }
    // The compiler itself gives one thread one checker, so the count alone does
    // not tell whether the Program is held for a pooled one.
    if digest, err := program.DeclarationShapeDigest(program.SourceFile(source)); err != nil || digest == "" {
      t.Errorf("%s: the load gave the digest %q, %v", row.name, digest, err)
    }
  }
  t.Setenv("TTSC_LINKED_CHECK_DIAGNOSTICS", "")
  t.Setenv(shimcompiler.BatchEnv, "1")
  session, diagnostics, err := driver.NewSession(root, "check.json", driver.LoadProgramOptions{Checkers: 4})
  if err != nil || session == nil {
    t.Fatalf("open: %v %v", err, diagnostics)
  }
  t.Cleanup(func() { _ = session.Close() })
  if count := liveCheckerPoolSize(session.Program().TSProgram); count != 1 {
    t.Errorf("a resident session has %d checkers", count)
  }

  two := load("1", "check.json", driver.LoadProgramOptions{Checkers: 2})
  if count := liveCheckerPoolSize(two.TSProgram); count != 2 {
    t.Errorf("a check asked for 2 checkers has %d", count)
  }
  written := map[string]string{}
  if _, diagnostics, err := two.EmitAllRaw(func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    written[filepath.Base(string(file))] = text
    return nil
  }); err != nil || len(diagnostics) != 0 {
    t.Fatalf("emit: %v %v", err, diagnostics)
  }
  if len(written) != 1 || written["check.tsbuildinfo"] == "" {
    t.Errorf("the check wrote %v", sortedKeys(written))
  }
}

// liveCheckerPoolSize counts the checkers of a Program.
func liveCheckerPoolSize(program *shimcompiler.Program) int {
  var count atomic.Int32
  program.ForEachCheckerParallel(func(_ int, _ *shimchecker.Checker) {
    count.Add(1)
  })
  return int(count.Load())
}

// distinctFileCheckerCount counts the checkers the authored files belong to.
func distinctFileCheckerCount(program *shimcompiler.Program) int {
  seen := map[*shimchecker.Checker]struct{}{}
  for _, file := range program.SourceFiles() {
    if file == nil || file.IsDeclarationFile {
      continue
    }
    checker, done := program.GetTypeCheckerForFile(context.Background(), file)
    if checker != nil {
      seen[checker] = struct{}{}
    }
    if done != nil {
      done()
    }
  }
  return len(seen)
}

// readAliasTypes prints the declared type of every alias of f1.ts and f4.ts as
// the Program's own checker reads it.
func readAliasTypes(t *testing.T, program *driver.Program, root string) map[string]string {
  t.Helper()
  out := map[string]string{}
  for _, name := range []string{"f1.ts", "f4.ts"} {
    file := program.SourceFile(filepath.Join(root, "src", name))
    if file == nil {
      t.Fatalf("the Program lacks %s", name)
    }
    for _, statement := range file.Statements.Nodes {
      if statement.Kind != shimast.KindTypeAliasDeclaration {
        continue
      }
      alias := statement.AsTypeAliasDeclaration()
      symbol := program.Checker.GetSymbolAtLocation(alias.Name())
      if symbol == nil {
        t.Fatalf("%s has no symbol", alias.Name().Text())
      }
      out[alias.Name().Text()] = program.Checker.TypeToString(shimchecker.Checker_getDeclaredTypeOfSymbol(program.Checker, symbol))
    }
  }
  return out
}
