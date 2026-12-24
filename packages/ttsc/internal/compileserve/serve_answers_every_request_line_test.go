package compileserve

import (
  "bytes"
  "encoding/json"
  "errors"
  "io"
  "os"
  "path/filepath"
  "reflect"
  "runtime/debug"
  "strings"
  "sync"
  "testing"
  "testing/synctest"
  "time"

  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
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
//  4. Ask to leave before a build and after one, and give the state to another
//     host: it answers the same and checks nothing (samchon/ttsc#2893).
//  5. Send a request to a host of another compiler and to one that panics: both
//     decline, and only the panic is told on the error stream.
//  6. Break the output and the input: the host ends with status two.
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
  held = &state{options: options}
  if question(source) != "unknown" {
    t.Error("a host that compiled nothing answers")
  }

  const lookups = `{"lookups":true}`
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

  // A file with an unresolved import would be checked again by the next process.
  write("main.ts", library+"var main = 2;\n")
  const leaving = `{"leave":true}`
  if stays, _ := ask(&state{options: options}, leaving); len(stays) != 1 || !stays[0].AnswersLeave || stays[0].Left != nil || stays[0].Declined {
    t.Errorf("a host that compiled nothing leaves: %+v", stays)
  }
  gone, _ := ask(held, "{}", leaving)
  if len(gone) != 2 || !gone[0].AnswersLeave || gone[0].Left != nil || gone[1].Left == nil || *gone[1].Left == "" || gone[1].Telemetry.ProgramLoads != 2 {
    t.Fatalf("leaving: %+v", gone)
  }
  resumed, err := json.Marshal(request{State: *gone[1].Left})
  if err != nil {
    t.Fatal(err)
  }
  back, _ := ask(&state{options: options}, string(resumed))
  if len(back) != 1 || back[0].Status != gone[0].Status || back[0].Stdout != gone[0].Stdout || back[0].Telemetry.CheckedFiles != 0 || len(back[0].ProgramFiles) != 1 {
    t.Errorf("the next process: %+v, want the answer %+v", back, gone[0])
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

// TestServeRestsTheIdleCompilation verifies the host gives up the checkers of
// its Program once no request came for the idle period, and not before or after
// the end of its input.
//
//  1. Ask for one build, as a watch without a further edit does, and let the
//     idle period pass but for a moment: the Program is the one that was built.
//  2. Let the moment pass: another Program stands in its place, and the next
//     request is answered from it without a load.
//  3. Build again, end the input and let the idle period pass: the Program is
//     the one the host ended with.
//
// @evidence contracts/testing.md#behavioral-verification The actual request loop runs with the release it makes for itself, over a real project.
// @evidence contracts/testing.md#independent-expectations residentmemory.IdlePeriod states when a host is idle; a Program keeps its checkers for life, so only another one is without them.
// @evidence contracts/testing.md#distinguishing-cases One moment before and after the period separate a release that never comes, one that comes at once and one that drops the Program.
// @evidence contracts/testing.md#execution-ownership In-package Go unit in a synctest bubble, so the period costs no time; no process starts.
func TestServeRestsTheIdleCompilation(t *testing.T) {
  root := t.TempDir()
  config := filepath.Join(root, "tsconfig.json")
  for file, text := range map[string]string{
    config:                         `{"compilerOptions":{"noLib":true,"types":[],"noEmit":true},"files":["main.ts"]}`,
    filepath.Join(root, "main.ts"): "const main = 1;\n",
  } {
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  synctest.Test(t, func(t *testing.T) {
    held := &state{options: shimcompiler.ResidentCompilationOptions{
      Args:             []string{"-p", config},
      CurrentDirectory: root,
      LibraryDirectory: root,
      FS:               osvfs.FS(),
      Start:            command.Start,
    }}
    in, requests := io.Pipe()
    answers, out := io.Pipe()
    done := make(chan int)
    go func() { done <- serve(held, in, out, io.Discard) }()
    decoder := json.NewDecoder(answers)
    ask := func(line string) (answer response) {
      if _, err := io.WriteString(requests, line+"\n"); err != nil {
        t.Fatal(err)
      }
      if err := decoder.Decode(&answer); err != nil {
        t.Fatal(err)
      }
      synctest.Wait()
      return answer
    }
    program := func() uintptr {
      return reflect.ValueOf(held.compilation).Elem().FieldByName("program").Pointer()
    }
    if first := ask("{}"); first.Declined || first.Telemetry.ProgramLoads != 1 {
      t.Fatalf("the build: %+v", first)
    }
    built := program()
    time.Sleep(residentmemory.IdlePeriod - time.Millisecond)
    synctest.Wait()
    if program() != built {
      t.Error("the host rested before it was idle")
    }
    time.Sleep(time.Millisecond)
    synctest.Wait()
    if now := program(); now == built || now == 0 {
      t.Errorf("the idle host holds the Program %#x, built as %#x", now, built)
    }
    if next := ask(`{"complete":true}`); !next.Telemetry.Reused || next.Telemetry.ProgramLoads != 1 || next.Telemetry.CheckedFiles != 0 {
      t.Errorf("after the rest: %+v", next)
    }
    // Only a file to check gives the rested Program its checkers back.
    if err := os.WriteFile(filepath.Join(root, "main.ts"), []byte("const main = 2;\n"), 0o644); err != nil {
      t.Fatal(err)
    }
    if edited := ask(`{"invalidate":true}`); edited.Declined {
      t.Fatalf("the edit: %+v", edited)
    }
    left := program()
    if err := requests.Close(); err != nil {
      t.Fatal(err)
    }
    if code := <-done; code != 0 {
      t.Errorf("exit status %d", code)
    }
    time.Sleep(residentmemory.IdlePeriod)
    synctest.Wait()
    if now := program(); now != left {
      t.Errorf("a release ran after the end: %#x became %#x", left, now)
    }
  })
}

// TestServeKeepsAReleaseOutOfARequest verifies a release and a request that
// meet take turns, since both move the one compilation, and that a release
// holds up no shutdown.
//
//  1. Let a release start while a build reads its files: the build holds the
//     compilation, answers, and the release rests what it built.
//  2. End the input while a release holds the compilation: the host ends.
//
// @evidence contracts/testing.md#behavioral-verification The host's own release starts from inside the actual build, through the disk the build reads.
// @evidence contracts/testing.md#independent-expectations The state is one value two goroutines change, so one of them has to wait; a rest that came before the build ended leaves the built Program unrested.
// @evidence contracts/testing.md#distinguishing-cases A request without the lock is found free, and a release without it finds nothing to rest yet.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project; no process starts and nothing waits for time.
func TestServeKeepsAReleaseOutOfARequest(t *testing.T) {
  root := t.TempDir()
  config := filepath.Join(root, "tsconfig.json")
  if err := os.WriteFile(config, []byte(`{"compilerOptions":{"noLib":true,"types":[],"noEmit":true},"files":["main.ts"]}`), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(root, "main.ts"), []byte("const main = 1;\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  held := &state{}
  released := make(chan struct{})
  start := sync.OnceFunc(func() {
    if held.mutex.TryLock() {
      held.mutex.Unlock()
      t.Error("the build leaves the compilation to a release")
    }
    go func() {
      held.rest()
      close(released)
    }()
  })
  held.options = shimcompiler.ResidentCompilationOptions{
    Args:             []string{"-p", config},
    CurrentDirectory: root,
    LibraryDirectory: root,
    FS:               readingDisk{FS: osvfs.FS(), read: start},
    Start:            command.Start,
  }
  var out bytes.Buffer
  if code := serve(held, strings.NewReader("{}\n"), &out, io.Discard); code != 0 || strings.Contains(out.String(), `"declined":true`) {
    t.Fatalf("the build: %d %s", code, out.String())
  }
  <-released
  if !reflect.ValueOf(held.compilation).Elem().FieldByName("rested").Bool() {
    t.Error("the release did not wait for the build")
  }

  held.mutex.Lock()
  defer held.mutex.Unlock()
  if code := serve(held, strings.NewReader(""), io.Discard, io.Discard); code != 0 {
    t.Errorf("the end of the input: %d", code)
  }
}

// readingDisk tells of each file before it is read.
type readingDisk struct {
  shimvfs.FS
  read func()
}

func (d readingDisk) ReadFile(file shimtspath.RootedFilePath) (string, bool) {
  d.read()
  return d.FS.ReadFile(file)
}

// TestRunServesOnlyTheInstalledCompiler verifies the host answers for the
// compiler whose commit it was linked with and for no other one.
//
//  1. Compare the module record of a build with the commit a package declares.
//  2. Start the command with too few arguments and with a relative executable.
//
// @evidence contracts/testing.md#behavioral-verification The comparison and the command's own argument checks are called as Run calls them.
// @evidence contracts/testing.md#independent-expectations Go's module reference defines the twelve digits a pseudo-version ends with.
// @evidence contracts/testing.md#distinguishing-cases The same commit, another one, a replaced module, a release version, no module and no record.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over literal records; no process starts.
func TestRunServesOnlyTheInstalledCompiler(t *testing.T) {
  const commit = "715a8bf8d11b6ffac48be74167ea8caefa09e7a7"
  record := func(modules ...*debug.Module) *debug.BuildInfo { return &debug.BuildInfo{Deps: modules} }
  linked := &debug.Module{Path: compilerModule, Version: "v0.0.0-20261217180605-715a8bf8d11b"}
  for _, c := range []struct {
    name   string
    build  *debug.BuildInfo
    commit string
    want   bool
  }{
    {"the same", record(&debug.Module{Path: "example.com/other", Version: "v1.0.0"}, linked), commit, true},
    {"another", record(linked), "815a8bf8d11b6ffac48be74167ea8caefa09e7a7", false},
    {"undeclared", record(linked), "", false},
    {"replaced", record(&debug.Module{Path: linked.Path, Version: linked.Version, Replace: linked}), commit, false},
    {"a release", record(&debug.Module{Path: compilerModule, Version: "v7.1.2"}), "v7.1.2", false},
    {"not linked", record(), commit, false},
    {"no record", nil, commit, false},
  } {
    if got := holdsCompiler(c.build, c.commit); got != c.want {
      t.Errorf("%s: %v, want %v", c.name, got, c.want)
    }
  }
  for _, args := range [][]string{{}, {"/tsc", "7.1.2", commit}, {"tsc", "7.1.2", commit, "-p"}} {
    var out, stderr bytes.Buffer
    if code := Run(args, strings.NewReader("{}\n"), &out, &stderr); code != 2 || out.Len() != 0 || stderr.Len() == 0 {
      t.Errorf("%v: %d %q %q", args, code, out.String(), stderr.String())
    }
  }
}

// brokenStream refuses every read and write.
type brokenStream struct{}

func (brokenStream) Read([]byte) (int, error)  { return 0, errors.New("broken") }
func (brokenStream) Write([]byte) (int, error) { return 0, errors.New("broken") }
