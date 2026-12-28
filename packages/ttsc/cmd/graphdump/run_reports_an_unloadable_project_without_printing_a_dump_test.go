package main

import (
  "bytes"
  "errors"
  "path/filepath"
  "strings"
  "testing"
)

// TestRunReportsAnUnloadableProjectWithoutPrintingADump verifies that a project
// the command cannot load, and a dump it cannot write, exit non-zero and name
// the cause on stderr.
//
// The viewer pipeline parses stdout as JSON, so a failed run must leave it
// empty.
//
//  1. Run the command against a tsconfig that does not exist, a malformed one and
//     one that the compiler refuses.
//  2. Require 1, an empty stdout, and the command, the config and the cause on
//     stderr.
//  3. Dump a valid project to an output that refuses it, and require 1 and the
//     cause.
//
// @evidence contracts/testing.md#behavioral-verification The whole command runs, and its exit code and both streams are read.
// @evidence contracts/testing.md#independent-expectations Status 1, the empty stdout and the named config follow the command's rule that stdout is JSON only. The refusal's text is the test's own.
// @evidence contracts/testing.md#distinguishing-cases An absent config fails before it is parsed, a malformed one after, a refused one by its options, and a refused output only once the graph is built.
// @evidence contracts/testing.md#execution-ownership The command runs in this process over a temporary project. The refused output is a writer of the test, and no Git command runs.
func TestRunReportsAnUnloadableProjectWithoutPrintingADump(t *testing.T) {
  root := t.TempDir()
  writeGraphdumpFile(t, filepath.Join(root, "malformed.json"), "{ malformed")
  writeGraphdumpFile(t, filepath.Join(root, "refused.json"), `{"compilerOptions":{"nope":true},"files":["main.ts"]}`)
  for config, cause := range map[string]string{
    "absent.json":    "tsconfig not found: ",
    "malformed.json": "error",
    "refused.json":   "Unknown compiler option 'nope'",
  } {
    var out, errOut bytes.Buffer
    code := command{stdout: &out, stderr: &errOut}.run([]string{"--cwd", root, "--tsconfig", config}, nil)
    if code != 1 || out.Len() != 0 {
      t.Errorf("%s ended with %d and wrote %q to stdout", config, code, out.String())
    }
    if !strings.HasPrefix(errOut.String(), "graphdump: could not load ") || !strings.Contains(errOut.String(), config) {
      t.Errorf("stderr does not name the command and %s: %q", config, errOut.String())
    }
    if !strings.Contains(errOut.String(), cause) {
      t.Errorf("%s does not say %q: %q", config, cause, errOut.String())
    }
  }

  writeGraphdumpFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"skipLibCheck":true},"files":["main.ts"]}`)
  writeGraphdumpFile(t, filepath.Join(root, "main.ts"), "export const value = 1;\n")
  var errOut bytes.Buffer
  if code := (command{stdout: refusedOutput{}, stderr: &errOut}).run([]string{"--cwd", root}, noGit); code != 1 || errOut.String() != "graphdump: refused\n" {
    t.Errorf("a refused output ended with %d and %q", code, errOut.String())
  }
}

type refusedOutput struct{}

func (refusedOutput) Write([]byte) (int, error) { return 0, errors.New("refused") }
