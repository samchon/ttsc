package compileserve

import (
  "bytes"
  "encoding/json"
  "errors"
  "io"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestServeAnswersEveryRequestLine verifies each request line gets one answer,
// that a request the host cannot serve is declined without an effect, and that
// the host goes on after it.
//
//  1. Send a build, an edit, a line that is no request and a build: the edit
//     updates the Program, and the build after the bad line loads it again.
//     Only a load names the Program's files, and an update says they stayed.
//  2. Ask whether a source reads as the Program holds it, with the held text on
//     the disk, another one and the held one again, then without a Program:
//     nothing is compiled (samchon/ttsc#2881).
//  3. Ask where an import without a file is looked for, before a build and after
//     one that left it: the second answer names the place and compiles nothing
//     (samchon/ttsc#2895).
//  4. Send a request to a host of another compiler and to one that panics: both
//     decline, and only the panic is told on the error stream.
//  5. Break the output and the input: the host ends with status two.
//
// @evidence contracts/testing.md#behavioral-verification The actual request loop reads lines and writes the answers this case decodes; the build's output file is read from disk.
// @evidence contracts/testing.md#independent-expectations The protocol gives one answer per line, and the project holds one source, so the counts are zero or one.
// @evidence contracts/testing.md#distinguishing-cases A load, an update, a bad line, a foreign compiler, a panic and both broken streams each have their own answer.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project; no process starts.
func TestServeAnswersEveryRequestLine(t *testing.T) {
  root := t.TempDir()
  write := func(name, text string) string {
    file := filepath.Join(root, name)
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
    return file
  }
  config := write("tsconfig.json", `{"compilerOptions":{"noLib":true,"types":[],"outDir":"dist","rootDir":"."},"files":["main.ts"]}`)
  library := "interface Array<T> {}\ninterface Boolean {}\ninterface Function {}\ninterface CallableFunction {}\ninterface NewableFunction {}\ninterface IArguments {}\ninterface Number {}\ninterface Object {}\ninterface RegExp {}\ninterface String {}\n"
  source := write("main.ts", library+"var main = 1;\n")
  options := shimcompiler.ResidentCompilationOptions{
    Args:             []string{"-p", config},
    CurrentDirectory: root,
    LibraryDirectory: root,
    FS:               osvfs.FS(),
    Start:            command.Start,
  }
  ask := func(held *state, lines ...string) ([]response, string) {
    t.Helper()
    var out, stderr bytes.Buffer
    if code := serve(held, strings.NewReader(strings.Join(lines, "\n")), &out, &stderr); code != 0 {
      t.Fatalf("exit status %d: %s", code, stderr.String())
    }
    var answers []response
    decoder := json.NewDecoder(&out)
    for decoder.More() {
      var answer response
      if err := decoder.Decode(&answer); err != nil {
        t.Fatal(err)
      }
      if answer.Telemetry.PID != os.Getpid() {
        t.Fatalf("an answer without its process: %+v", answer)
      }
      answers = append(answers, answer)
    }
    return answers, stderr.String()
  }

  held := &state{options: options}
  first, _ := ask(held, "{}", "", `{"complete":true}`)
  if len(first) != 2 || first[0].Declined || first[0].Status != 0 || first[0].Telemetry.Reused || len(first[0].ProgramFiles) != 1 || first[0].ProgramFilesUnchanged {
    t.Fatalf("the first build: %+v", first)
  }
  if !first[1].Telemetry.Reused || first[1].Telemetry.ParsedFiles != 0 || first[1].ProgramFiles != nil || !first[1].ProgramFilesUnchanged {
    t.Fatalf("nothing changed: %+v", first[1])
  }
  write("main.ts", library+"var main = 2;\n")
  edit, err := json.Marshal(request{Changed: []string{source}, Complete: true})
  if err != nil {
    t.Fatal(err)
  }
  next, told := ask(held, string(edit), "no request", string(edit))
  if len(next) != 3 {
    t.Fatalf("answers: %+v", next)
  }
  if !next[0].Telemetry.Reused || next[0].Telemetry.ParsedFiles != 1 || next[0].Telemetry.ProgramLoads != 1 || next[0].Telemetry.ProgramUpdates != 2 || next[0].ProgramFiles != nil || !next[0].ProgramFilesUnchanged {
    t.Errorf("the edit: %+v", next[0])
  }
  if !next[1].Declined || !strings.Contains(told, "invalid request") {
    t.Errorf("the bad line: %+v %q", next[1], told)
  }
  if next[2].Declined || next[2].Telemetry.Reused || next[2].Telemetry.ProgramLoads != 2 || len(next[2].ProgramFiles) != 1 || next[2].ProgramFilesUnchanged {
    t.Errorf("after the bad line: %+v", next[2])
  }
  if text, err := os.ReadFile(filepath.Join(root, "dist", "main.js")); err != nil || !strings.Contains(string(text), "main = 2") {
    t.Errorf("the output: %q %v", text, err)
  }

  // A question compiles nothing, and compares what the Program was parsed from.
  question := func(paths ...string) string {
    t.Helper()
    line, err := json.Marshal(request{Candidates: paths})
    if err != nil {
      t.Fatal(err)
    }
    answers, _ := ask(held, string(line))
    if len(answers) != 1 || !answers[0].AnswersCandidates || answers[0].Declined || answers[0].Telemetry.ProgramLoads != held.loads {
      t.Fatalf("the question: %+v", answers)
    }
    return answers[0].Membership
  }
  loads, updates := held.loads, held.updates
  outside := filepath.Join(root, "outside.ts")
  if !next[2].AnswersCandidates || question(source) != "same" || question(source, outside) != "unknown" || question("main.ts") != "unknown" {
    t.Error("an equal text, a path outside the Program and a relative one are told apart wrongly")
  }
  write("main.ts", library+"var main = 3;\n")
  if question(outside, source) != "moved" {
    t.Error("another text on the disk is not told")
  }
  write("main.ts", library+"var main = 2;\n")
  if question(source) != "same" || held.loads != loads || held.updates != updates {
    t.Error("a restored text is not told, or a question compiled something")
  }
  if err := os.Remove(config); err != nil {
    t.Fatal(err)
  }
  ask(held, "{}")
  if question(source) != "unknown" {
    t.Error("the Program of a config that is gone still answers")
  }
  const lookups = `{"lookups":true}`
  if gone, _ := ask(held, lookups); len(gone) != 1 || !gone[0].AnswersLookups || gone[0].Lookups != nil {
    t.Errorf("the Program of a config that is gone names places: %+v", gone)
  }
  held = &state{options: options}
  if question(source) != "unknown" {
    t.Error("a host that compiled nothing answers")
  }

  if unknown, _ := ask(held, lookups); len(unknown) != 1 || !unknown[0].AnswersLookups || unknown[0].Lookups != nil {
    t.Errorf("a host that compiled nothing names places: %+v", unknown)
  }
  write("tsconfig.json", `{"compilerOptions":{"noLib":true,"types":[],"outDir":"dist","rootDir":".","module":"esnext","moduleResolution":"bundler"},"files":["main.ts"]}`)
  write("main.ts", library+"import \"./absent\";\n")
  left, _ := ask(held, "{}", lookups)
  if len(left) != 2 || !left[0].AnswersLookups || left[0].Lookups != nil || left[1].Lookups == nil || left[1].Telemetry.ProgramLoads != 1 {
    t.Fatalf("the places of an import: %+v", left)
  }
  if text := strings.Join(left[1].Lookups.Lines, "\n"); !strings.Contains(text, "/absent.ts' does not exist.") || len(left[1].Lookups.Files) != 0 {
    t.Errorf("the places of an import: %+v", left[1].Lookups)
  }

  foreign, told := ask(&state{foreign: true, options: options}, "{}")
  if len(foreign) != 1 || !foreign[0].Declined || told != "" {
    t.Errorf("another compiler: %+v %q", foreign, told)
  }
  broken := options
  broken.FS = nil
  panicked, told := ask(&state{options: broken}, "{}")
  if len(panicked) != 1 || !panicked[0].Declined || !strings.Contains(told, "request panicked") {
    t.Errorf("a panic: %+v %q", panicked, told)
  }

  var stderr bytes.Buffer
  if code := serve(&state{foreign: true}, strings.NewReader("{}\n"), brokenStream{}, &stderr); code != 2 || !strings.Contains(stderr.String(), "write error") {
    t.Errorf("a closed output: %d %q", code, stderr.String())
  }
  stderr.Reset()
  if code := serve(&state{foreign: true}, brokenStream{}, io.Discard, &stderr); code != 2 || !strings.Contains(stderr.String(), "read error") {
    t.Errorf("a broken input: %d %q", code, stderr.String())
  }
}

// brokenStream refuses every read and write.
type brokenStream struct{}

func (brokenStream) Read([]byte) (int, error) { return 0, errors.New("broken") }

func (brokenStream) Write([]byte) (int, error) { return 0, errors.New("broken") }
