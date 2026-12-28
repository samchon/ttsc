package main

import (
  "bytes"
  "encoding/json"
  "errors"
  "os"
  "path/filepath"
  "reflect"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/wasm/host"
  typiaadapter "github.com/samchon/typia/packages/typia/native/adapter"
  nativecontext "github.com/samchon/typia/packages/typia/native/core/context"
)

// TestTypiaTransformNamesFilesByTheDirectoryItIsGiven verifies the working
// directory of a transform and the answers for what has no place in it.
//
// A relative `--cwd` once gave every file an absolute name, so the transform
// left all of them out and still reported success.
//
//  1. Transform a project by an absolute, a relative and no directory.
//  2. Break its configuration and require the compiler's finding.
//  3. Convert reports without a position, name a file that shares no root with
//     the directory, read a missing configuration, and write to a closed stream.
//
// @evidence contracts/testing.md#behavioral-verification The command behind the plugin runs on a project on disk with the installed typia, and the conversions receive the source files of its Program.
// @evidence contracts/testing.md#independent-expectations One project has one answer however its directory is spelled; TS6046 is TypeScript's code for an unknown option value.
// @evidence contracts/testing.md#distinguishing-cases Three spellings of one directory, a valid and an invalid configuration, a report without and with an impossible start against one that keeps its start but has no length, and a stream that accepts nothing.
// @evidence contracts/testing.md#execution-ownership A native unit; the compiler and typia are libraries of the test process, and nothing is built or started.
func TestTypiaTransformNamesFilesByTheDirectoryItIsGiven(t *testing.T) {
  root := project(t, "import typia from \"typia\";\nexport const is = typia.is<number>(1);\n", "")
  transform := func(args ...string) (int, string, string) {
    var stdout, stderr bytes.Buffer
    code := runTypiaTransform(nil, args, &stdout, &stderr)
    return code, stdout.String(), stderr.String()
  }

  t.Chdir(filepath.Dir(root))
  code, want, stderr := transform("--cwd=" + root)
  if code != 0 || stderr != "" || !strings.Contains(want, `"src/index.ts":`) {
    t.Fatalf("absolute: status %d, stdout %q, stderr %q", code, want, stderr)
  }
  if code, got, stderr := transform("--cwd=" + filepath.Base(root)); code != 0 || got != want || stderr != "" {
    t.Errorf("relative: status %d, stdout %q, stderr %q, want %q", code, got, stderr, want)
  }
  t.Chdir(root)
  if code, got, stderr := transform(); code != 0 || got != want || stderr != "" {
    t.Errorf("no directory: status %d, stdout %q, stderr %q, want %q", code, got, stderr, want)
  }

  var files *host.ParsedFiles
  prog, _, err := files.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil || prog == nil {
    t.Fatalf("load: %v", err)
  }
  defer prog.Close()
  file := prog.SourceFiles()[0]
  name := filepath.ToSlash(string(file.FileName()))
  zero, negative, length := 0, -1, 6
  for _, row := range []struct {
    diag nativecontext.ITypiaDiagnostic
    want typiaTransformDiag
  }{
    {nativecontext.ITypiaDiagnostic{Length: &length}, typiaTransformDiag{File: name, Code: "typia.is", Message: "why"}},
    {nativecontext.ITypiaDiagnostic{Start: &negative, Length: &length}, typiaTransformDiag{File: name, Code: "typia.is", Message: "why"}},
    {nativecontext.ITypiaDiagnostic{Start: &zero}, typiaTransformDiag{File: name, Start: &zero, Line: 1, Column: 1, Code: "typia.is", Message: "why"}},
  } {
    row.diag.File, row.diag.Code, row.diag.Message = file, "typia.is", "why"
    if got := newTypiaTransformDiag(&row.diag); !reflect.DeepEqual(got, row.want) {
      t.Errorf("start %v became %#v, want %#v", row.diag.Start, got, row.want)
    }
  }

  // Two Windows drives share no root, and neither do these two.
  if got := typiaSourceFileKey("project", name); got != name {
    t.Errorf("a file without a relative name is called %q, want %q", got, name)
  }
  if got := readTypiaPluginOptions(root, "missing.json"); got != (typiaadapter.PluginOptions{}) {
    t.Errorf("a missing configuration sets %#v", got)
  }
  rewrite, reported := buildTypiaTransform(prog, root, "tsconfig.json")
  var errs bytes.Buffer
  if code := runTypiaTransformProject(prog, root, rewrite, reported, closedStream{}, &errs); code != 3 || errs.String() != "typia transform: encode output: the stream is closed\n" {
    t.Errorf("a closed stream: status %d, stderr %q", code, errs.String())
  }

  config, err := json.Marshal(map[string]any{
    "compilerOptions": map[string]any{"target": "nonsense"},
    "files":           []string{"src/index.ts"},
  })
  if err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(root, "tsconfig.json"), config, 0o644); err != nil {
    t.Fatal(err)
  }
  if code, stdout, stderr := transform(); code != 2 || stdout != "" || !strings.Contains(stderr, "TS6046") {
    t.Errorf("a broken configuration: status %d, stdout %q, stderr %q", code, stdout, stderr)
  }
}

// closedStream accepts nothing.
type closedStream struct{}

func (closedStream) Write([]byte) (int, error) { return 0, errors.New("the stream is closed") }
