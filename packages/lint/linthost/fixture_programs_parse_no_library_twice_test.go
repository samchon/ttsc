package linthost

import (
  "path/filepath"
  "sync/atomic"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/bundled"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// TestFixtureProgramsParseNoLibraryTwice verifies the many small Programs of
// this package share the work that does not depend on their few lines.
//
// Each type-aware case loads a Program over the default libraries. Parsing them,
// or merging their globals into five checkers, cost far more than the case.
//
//  1. Load a fixture, then count the libraries that a second fixture and a check
//     command ask for, and those they parse.
//  2. Require the second fixture's own source in a tree of its own, with its text.
//  3. Require one checker in each pool, and none beside it after a type-aware
//     cycle that reported its finding.
//
// @evidence contracts/testing.md#behavioral-verification The compiler asks two counting hosts, one above and one below the shared libraries, during a real load and a real check command; the lint cycle runs a type-aware rule and reports.
// @evidence contracts/testing.md#independent-expectations The compiler carries the text of its libraries, so one parse serves the process: no second parse. One file needs one checker, and built-in rules borrow it from the pool.
// @evidence contracts/testing.md#distinguishing-cases A library and an authored source, a direct load and a command. check_serve_shares_parsed_files_across_projects and load_program_keeps_checker_pool own the product's own sharing and pool.
// @evidence contracts/testing.md#execution-ownership An in-process Go test that runs alone, because it counts what the process parses. The command's project is a temporary directory.
func TestFixtureProgramsParseNoLibraryTwice(t *testing.T) {
  runAlone(t)
  root := memoryProjectRoot(t)
  load := func(source string) *program {
    t.Helper()
    prog, diagnostics, err := loadMemoryProgram(t, root, map[string]string{
      "tsconfig.json": lintProjectConfig(t, "main.ts"),
      "src/main.ts":   source,
    }, loadProgramOptions{forceNoEmit: true})
    if err != nil || len(diagnostics) != 0 {
      t.Fatalf("load: %v %v", err, diagnostics)
    }
    t.Cleanup(prog.close)
    return prog
  }
  load("export const first = 1;\n")

  var asked, parsed atomic.Int64
  wrapCompilerHost = func(host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
    return libraryCountingHost{shareFixtureLibraries(libraryCountingHost{host, &parsed}), &asked}
  }
  t.Cleanup(func() { wrapCompilerHost = shareFixtureLibraries })

  source := "declare function work(): Promise<void>;\nwork();\n"
  second := load(source)
  if asked.Load() == 0 {
    t.Fatal("the second fixture read no library")
  }
  file := second.sourceFileByPath(filepath.Join(root, "src", "main.ts"))
  if file == nil || file.Text() != source {
    t.Fatalf("the second fixture lost its own source: %v", file)
  }
  if checkers := second.tsProgram.Options().Checkers; checkers == nil || *checkers != 1 {
    t.Fatalf("a fixture's pool holds %v checkers, want 1", checkers)
  }
  engine, err := newRuleSnapshotEngine("typescript/no-floating-promises", nil)
  if err != nil {
    t.Fatal(err)
  }
  if findings := second.runLintCycle(engine); len(findings) != 1 {
    t.Fatalf("findings = %+v, want one", findings)
  }
  if second.checker != nil {
    t.Fatal("a built-in rule made a checker beside the pool")
  }

  asked.Store(0)
  project := seedLintProject(t, source)
  seedLintRules(t, project, map[string]string{"typescript/no-floating-promises": "error"})
  code, _, stderr := runCommand(t, []string{"check", "--cwd", project, "--plugins-json", lintManifest(t), "--noEmit"})
  if code != 2 || !diagnosticOutputContains(stderr, "[typescript/no-floating-promises]") {
    t.Fatalf("check: code=%d stderr=%q", code, stderr)
  }
  if asked.Load() == 0 {
    t.Fatal("the command read no library")
  }
  if count := parsed.Load(); count != 0 {
    t.Fatalf("%d libraries were parsed again", count)
  }
}

// libraryCountingHost counts the default libraries asked of the host it wraps.
type libraryCountingHost struct {
  shimcompiler.CompilerHost
  libraries *atomic.Int64
}

func (h libraryCountingHost) GetSourceFile(options shimast.SourceFileParseOptions) *shimast.SourceFile {
  if bundled.IsBundled(string(options.FileName)) {
    h.libraries.Add(1)
  }
  return h.CompilerHost.GetSourceFile(options)
}
