package driver

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestProgramLoadReportsItsFilesForTheNamedProject verifies a load writes its
// Program's files where a watch coordinator asked, and only for the project it
// named.
//
// A watch build that ran a plugin host reported no membership, so the watch
// listed the whole Program again after every edit. A host that also loads
// delegated workspace projects must not report theirs in its place.
//
//  1. Name the project and load it: the report holds each of its source files
//     on a line of its own.
//  2. Name another project and load this one: no report is written.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram runs over a temporary project with the coordinator's environment set, and the written file is read back.
// @evidence contracts/testing.md#independent-expectations The authored sources are expected among the reported files; a mismatched project expects no file at all.
// @evidence contracts/testing.md#distinguishing-cases A matching and a different named project separate a report from none, so a loader that always or never reports fails.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary files with process environment the test restores; no native binary starts.
func TestProgramLoadReportsItsFilesForTheNamedProject(t *testing.T) {
  root := t.TempDir()
  write := residentFixtureWriter(t, root)
  config := write("tsconfig.json", `{"compilerOptions":{"noEmit":true,"types":[]},"include":["src"]}`)
  alpha := write("src/alpha.ts", "export const alpha = 1;\n")
  beta := write("src/beta.ts", "export const beta = 2;\n")
  report := filepath.Join(t.TempDir(), "program-files.txt")
  t.Setenv(ProgramFilesEnv, report)

  load := func() {
    t.Helper()
    program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{})
    if err != nil || len(diagnostics) != 0 {
      t.Fatalf("LoadProgram: %v %v", err, diagnostics)
    }
    program.Close()
  }

  // 1. The named project reports its files.
  t.Setenv(ProgramFilesConfigEnv, config)
  load()
  data, err := os.ReadFile(report)
  if err != nil {
    t.Fatalf("no report for the named project: %v", err)
  }
  listed := map[string]bool{}
  for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
    listed[filepath.Clean(line)] = true
  }
  for _, source := range []string{alpha, beta} {
    if !listed[filepath.Clean(source)] {
      t.Fatalf("report misses %s: %q", source, data)
    }
  }

  // 2. Another named project leaves this load unreported.
  if err := os.Remove(report); err != nil {
    t.Fatal(err)
  }
  t.Setenv(ProgramFilesConfigEnv, filepath.Join(root, "other", "tsconfig.json"))
  load()
  if _, err := os.Stat(report); !os.IsNotExist(err) {
    t.Fatalf("a load of another project wrote a report: %v", err)
  }
}
