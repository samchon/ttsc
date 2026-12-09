package driver

import (
  "os"
  "os/exec"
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

// TestProgramLoadReportsItsFilesForTheNamedProject verifies a load writes its
// Program's files where a watch coordinator asked, and only for the project it
// named under the Program's case policy, because a watch build that ran a
// plugin host otherwise listed the whole Program again after every edit.
//
//  1. Name the project and load it in a child host: the report holds each of
//     its source files on a line of its own.
//  2. Name another project: no report is written.
//  3. Name the project in other letter case: a case-insensitive Program
//     reports, and a case-sensitive one does not.
//
// @evidence contracts/testing.md#behavioral-verification The test binary re-executes itself as the host, LoadProgram runs over a temporary project with the coordinator's variables in that child's environment, and the written file is read back.
// @evidence contracts/testing.md#independent-expectations The authored sources are expected among the reported files; a different project, or another spelling under a case-sensitive policy, names another file and expects no report.
// @evidence contracts/testing.md#distinguishing-cases A matching and a different project separate a report from none; the case-variant spelling under both policies fails a loader that decides by OS name or by exact spelling.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary files; the coordinator's variables reach a child test process as its inputs, so the test process's own environment is untouched, and no native binary starts.
func TestProgramLoadReportsItsFilesForTheNamedProject(t *testing.T) {
  if root := os.Getenv("TTSC_PROGRAM_FILES_TEST_ROOT"); root != "" {
    policy := tspath.CaseInsensitive
    if os.Getenv("TTSC_PROGRAM_FILES_TEST_POLICY") == "sensitive" {
      policy = tspath.CaseSensitive
    }
    fs := casePolicyFS{FS: DefaultFS(), policy: policy}
    program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: fs})
    if err != nil || len(diagnostics) != 0 {
      t.Fatalf("LoadProgram: %v %v", err, diagnostics)
    }
    program.Close()
    return
  }
  root := t.TempDir()
  write := residentFixtureWriter(t, root)
  config := write("tsconfig.json", `{"compilerOptions":{"noEmit":true,"types":[]},"include":["src"]}`)
  alpha := write("src/alpha.ts", "export const alpha = 1;\n")
  beta := write("src/beta.ts", "export const beta = 2;\n")
  report := filepath.Join(t.TempDir(), "program-files.txt")
  // load runs one host that names a project for the report and returns the
  // report it wrote, if any.
  load := func(named, policy string) ([]byte, bool) {
    t.Helper()
    command := exec.Command(os.Args[0], "-test.run=^TestProgramLoadReportsItsFilesForTheNamedProject$")
    command.Env = append(os.Environ(),
      "TTSC_PROGRAM_FILES_TEST_ROOT="+root,
      "TTSC_PROGRAM_FILES_TEST_POLICY="+policy,
      // The names the watch coordinator sets (BuildExecution.ts), spelled
      // out so the protocol, not the host's own constants, is under test.
      "TTSC_PROGRAM_FILES="+report,
      "TTSC_PROGRAM_FILES_CONFIG="+named,
    )
    if out, err := command.CombinedOutput(); err != nil {
      t.Fatalf("child host failed: %v: %s", err, out)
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
  data, reported := load(config, "insensitive")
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
  if _, reported := load(filepath.Join(root, "other", "tsconfig.json"), "insensitive"); reported {
    t.Fatal("a load of another project wrote a report")
  }

  // 3. The Program's case policy decides whether another spelling names it.
  variant := filepath.Join(root, "TSCONFIG.JSON")
  if _, reported := load(variant, "insensitive"); !reported {
    t.Fatal("a case-insensitive Program did not report for its config in other letter case")
  }
  if _, reported := load(variant, "sensitive"); reported {
    t.Fatal("a case-sensitive Program reported for another file name")
  }
}
