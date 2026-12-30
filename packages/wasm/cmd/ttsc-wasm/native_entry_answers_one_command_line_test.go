//go:build !js

package main

import (
  "bytes"
  "errors"
  "io"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestNativeEntryAnswersOneCommandLine verifies what `go run ./cmd/ttsc-wasm`
// prints and returns.
//
//  1. Ask for the help and the version, and name an unknown command.
//  2. Build, check and transform a project with one type error, and name a
//     config that does not exist.
//  3. Compare the status and the stream that holds the answer, and refuse the
//     result of each project command.
//
// @evidence contracts/testing.md#behavioral-verification The function behind the native main answers projects on disk and writes to the streams it is given, so a lost status, a wrong stream or a wrong payload fails.
// @evidence contracts/testing.md#independent-expectations The entry documents status 2 for a compiler error or a wrong command and status 3 for a result it could not write; the texts follow from the authored project, and 2322 is the compiler code of an unassignable type.
// @evidence contracts/testing.md#distinguishing-cases Three spellings of no work, an unknown command, three payloads of one project, an absent config and a stream that refuses the result each have an own outcome.
// @evidence contracts/testing.md#execution-ownership A native unit on a temporary project; the compiler is a library of the test process, and nothing is built or started.
func TestNativeEntryAnswersOneCommandLine(t *testing.T) {
  root := t.TempDir()
  for name, text := range map[string]string{
    "app.json": `{"compilerOptions":{"outDir":"dist","types":[]},"files":["index.ts"]}`,
    "index.ts": "export const wrong: number = \"text\";\n",
  } {
    if err := os.WriteFile(filepath.Join(root, name), []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  project := []string{"--cwd", root, "--tsconfig", "app.json"}
  for _, row := range []struct {
    args           []string
    status         int
    stdout, stderr []string
  }{
    {nil, 0, []string{"Usage: ttsc-wasm <command>"}, nil},
    {[]string{"--help"}, 0, []string{"Usage: ttsc-wasm <command>"}, nil},
    {[]string{"version"}, 0, []string{"ttsc-wasm 0.0.0-dev (commit dev, built unknown, "}, nil},
    {[]string{"publish"}, 2, nil, []string{`unknown command "publish"`, "Usage: ttsc-wasm <command>"}},
    {append([]string{"build"}, project...), 2, []string{`"code":2322`, `"output":{"dist/index.js":`}, nil},
    {append([]string{"check"}, project...), 2, []string{`"code":2322`, `"output":{}`}, nil},
    {append([]string{"transform"}, project...), 2, []string{`"code":2322`, `"typescript":{"index.ts":`}, nil},
    {[]string{"check", "--cwd=" + root}, 2, nil, []string{"ttsc-wasm check: tsconfig not found: "}},
  } {
    var stdout, stderr bytes.Buffer
    if status := run(row.args, &stdout, &stderr); status != row.status {
      t.Errorf("%q: status %d, want %d", row.args, status, row.status)
    }
    for name, stream := range map[string]struct {
      text string
      want []string
    }{"stdout": {stdout.String(), row.stdout}, "stderr": {stderr.String(), row.stderr}} {
      if len(stream.want) == 0 && stream.text != "" {
        t.Errorf("%q: %s holds %q, want nothing", row.args, name, stream.text)
      }
      for _, want := range stream.want {
        if !strings.Contains(stream.text, want) {
          t.Errorf("%q: %s holds %q, want %q", row.args, name, stream.text, want)
        }
      }
    }
  }
  for _, command := range []string{"build", "check", "transform"} {
    var stderr bytes.Buffer
    status := run(append([]string{command}, project...), refusingWriter{}, &stderr)
    if want := "ttsc-wasm " + command + ": write result: the reader left\n"; status != 3 || stderr.String() != want {
      t.Errorf("%s to a closed stream: status %d, stderr %q, want 3 and %q", command, status, stderr.String(), want)
    }
  }
}

// refusingWriter is a stream whose reader is gone.
type refusingWriter struct{}

var _ io.Writer = refusingWriter{}

func (refusingWriter) Write([]byte) (int, error) { return 0, errors.New("the reader left") }
