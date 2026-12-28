package main

import (
  "bytes"
  "encoding/json"
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestRunReportsAMeasurementOrItsAbsence verifies the benchmark prints one JSON
// line for a project it measured and nothing for one it could not.
//
// The structural benchmark parses the whole output of this command. An exit code
// of 0 without a line, or a line of another project, would become a published
// number.
//
//  1. Measure a project of two files, one of which calls the other.
//  2. Name a config that is absent, one that is malformed and one that the
//     compiler refuses. Require the cause.
//  3. Ask for help, and give a flag that does not exist.
//  4. Refuse the output.
//
// @evidence contracts/testing.md#behavioral-verification The whole command runs over a real project, and its exit code and both streams are read.
// @evidence contracts/testing.md#independent-expectations The fixture has two files, two functions and one call between the files, so both files are covered. The exit codes are the documented ones.
// @evidence contracts/testing.md#distinguishing-cases A measured project, an absent config, a malformed one, a refused one, a request for help, a refused flag and a refused output each end in their own way.
// @evidence contracts/testing.md#execution-ownership The command runs in this process over a temporary project; the refused output is a writer of the test.
func TestRunReportsAMeasurementOrItsAbsence(t *testing.T) {
  t.Parallel()
  root := t.TempDir()
  for name, content := range map[string]string{
    "tsconfig.json": `{"compilerOptions":{"lib":["es5"],"skipLibCheck":true,"target":"ES2022","module":"commonjs"},"files":["a.ts","b.ts"]}`,
    "invalid.json":  "{ invalid",
    "refused.json":  `{"compilerOptions":{"nope":true},"files":["a.ts"]}`,
    "a.ts":          "export function callee(): void {}\n",
    "b.ts":          "import { callee } from \"./a\";\nexport function caller(): void { callee(); }\n",
  } {
    if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0o644); err != nil {
      t.Fatal(err)
    }
  }

  var stdout, stderr bytes.Buffer
  if code := run([]string{"--cwd", root}, &stdout, &stderr); code != 0 || stderr.Len() != 0 {
    t.Fatalf("a valid project ended with %d: %s", code, stderr.String())
  }
  var measured metrics
  if err := json.Unmarshal(stdout.Bytes(), &measured); err != nil || strings.Count(stdout.String(), "\n") != 1 {
    t.Fatalf("the output is no single JSON line: %v\n%s", err, stdout.String())
  }
  if measured.Project != root || measured.Edges["value-call"] != 1 || measured.SymbolFiles != 2 ||
    measured.CoveredFiles != 2 || measured.Coverage != 1 || measured.LoadMs <= 0 {
    t.Errorf("measured %+v", measured)
  }

  for _, row := range []struct {
    name  string
    args  []string
    code  int
    want  string
    cause string
  }{
    {"an absent config", []string{"--cwd", root, "--tsconfig", "absent.json"}, 1, "graphbench: could not load ", "tsconfig not found: "},
    {"a malformed config", []string{"--cwd", root, "--tsconfig", "invalid.json"}, 1, "graphbench: could not load ", "error"},
    {"a refused config", []string{"--cwd", root, "--tsconfig", "refused.json"}, 1, "graphbench: could not load ", "Unknown compiler option 'nope'"},
    {"help", []string{"--help"}, 0, "Usage of graphbench", ""},
    {"an unknown flag", []string{"--nope"}, 2, "flag provided but not defined: -nope", ""},
  } {
    stdout.Reset()
    stderr.Reset()
    if code := run(row.args, &stdout, &stderr); code != row.code || stdout.Len() != 0 || !strings.HasPrefix(stderr.String(), row.want) {
      t.Errorf("%s ended with %d, %q and %q", row.name, code, stdout.String(), stderr.String())
    }
    if !strings.Contains(stderr.String(), row.cause) {
      t.Errorf("%s does not say %q: %q", row.name, row.cause, stderr.String())
    }
  }

  stderr.Reset()
  if code := run([]string{"--cwd", root}, refusedOutput{}, &stderr); code != 1 || stderr.String() != "graphbench: refused\n" {
    t.Errorf("a refused output ended with %d and %q", code, stderr.String())
  }
}

type refusedOutput struct{}

func (refusedOutput) Write([]byte) (int, error) { return 0, errors.New("refused") }
