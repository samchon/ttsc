package driver

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// casePolicyFS is the default filesystem under a declared case policy, so one
// host can load a Program as a case-sensitive or a case-insensitive one would.
type casePolicyFS struct {
  vfs.FS
  policy tspath.CaseSensitivity
}

func (fs casePolicyFS) CaseSensitivity() tspath.CaseSensitivity {
  return fs.policy
}

// TestProgramLoadReportsItsFilesForTheNamedProject verifies a load writes its
// Program's files where a watch coordinator asked, and only for the project it
// named under the Program's case policy, because a watch build that ran a
// plugin host otherwise listed the whole Program again after every edit.
//
//  1. Name the project and load it: the report holds each of
//     its source files on a line of its own.
//  2. Name another project: no report is written.
//     Name the project in other letter case: a case-insensitive Program
//     reports, and a case-sensitive one does not.
//  3. Report where an older report has a second name: that name keeps its text.
//  4. Report where a folder stands: no partial report stays.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram runs over a temporary project with the coordinator's variables set, and the written file is read back.
// @evidence contracts/testing.md#independent-expectations The authored sources are expected among the reported files; a different project, or another spelling under a case-sensitive policy, names another file and expects no report.
// @evidence contracts/testing.md#distinguishing-cases A matching and a different project separate a report from none; the case-variant spelling under both policies fails a loader that decides by OS name or by exact spelling.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary files; it sets the coordinator's variables for its own duration and starts no process.
func TestProgramLoadReportsItsFilesForTheNamedProject(t *testing.T) {
  root := t.TempDir()
  write := residentFixtureWriter(t, root)
  config := write("tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"noEmit":true,"types":[]},"include":["src"]}`)
  alpha := write("src/alpha.ts", "export const alpha = 1;\n")
  beta := write("src/beta.ts", "export const beta = 2;\n")
  report := filepath.Join(t.TempDir(), "program-files.txt")
  // The names the watch coordinator sets (BuildExecution.ts), spelled out so the
  // protocol, not the host's own constants, is under test.
  t.Setenv("TTSC_PROGRAM_FILES", report)
  // load names a project for the report and returns the report one load wrote,
  // if any.
  load := func(named string, policy tspath.CaseSensitivity) ([]byte, bool) {
    t.Helper()
    t.Setenv("TTSC_PROGRAM_FILES_CONFIG", named)
    program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: casePolicyFS{FS: DefaultFS(), policy: policy}})
    if err != nil || len(diagnostics) != 0 {
      t.Fatalf("LoadProgram: %v %v", err, diagnostics)
    }
    if err := program.Close(); err != nil {
      t.Fatal(err)
    }
    data, err := os.ReadFile(report)
    if os.IsNotExist(err) {
      return nil, false
    }
    if err != nil {
      t.Fatal(err)
    }
    if err := os.Remove(report); err != nil {
      t.Fatal(err)
    }
    return data, true
  }

  // 1. The named project reports its files.
  data, reported := load(config, tspath.CaseInsensitive)
  if !reported {
    t.Fatal("no report for the named project")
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
  if _, reported := load(filepath.Join(root, "other", "tsconfig.json"), tspath.CaseInsensitive); reported {
    t.Fatal("a load of another project wrote a report")
  }

  // The Program's case policy decides whether another spelling names it.
  variant := filepath.Join(root, "TSCONFIG.JSON")
  if _, reported := load(variant, tspath.CaseInsensitive); !reported {
    t.Fatal("a case-insensitive Program did not report for its config in other letter case")
  }
  if _, reported := load(variant, tspath.CaseSensitive); reported {
    t.Fatal("a case-sensitive Program reported for another file name")
  }

  // 3. A second name of the old report keeps the old text when the new report
  // takes its place whole.
  kept := filepath.Join(filepath.Dir(report), "kept.txt")
  if err := os.WriteFile(kept, []byte("old"), 0o600); err != nil {
    t.Fatal(err)
  }
  if err := os.Link(kept, report); err != nil {
    t.Fatal(err)
  }
  if data, _ := load(config, tspath.CaseInsensitive); !strings.Contains(string(data), "alpha.ts") {
    t.Fatalf("the old report was not replaced: %q", data)
  }
  if data, err := os.ReadFile(kept); err != nil || string(data) != "old" {
    t.Fatalf("the report was written in place: %q %v", data, err)
  }

  // 4. A report that cannot take its name leaves nothing beside it.
  if err := os.MkdirAll(filepath.Join(report, "taken"), 0o755); err != nil {
    t.Fatal(err)
  }
  t.Setenv("TTSC_PROGRAM_FILES_CONFIG", config)
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{})
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("LoadProgram: %v %v", err, diagnostics)
  }
  if err := program.Close(); err != nil {
    t.Fatal(err)
  }
  entries, err := os.ReadDir(filepath.Dir(report))
  if err != nil || len(entries) != 2 {
    t.Fatalf("a failed report left %v (%v), want the folder in its place and the kept file", entries, err)
  }
}
