package compileserve

import (
  "encoding/json"
  "io"
  "os"
  "path/filepath"
  "reflect"
  "runtime"
  "testing"
  "testing/synctest"
  "time"

  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// TestServeRestsTheIdleCompilation verifies the host gives up the checkers an
// edit in place left once no request came for the idle period, and not before
// or after the end of its input.
//
//  1. Build, edit the one source in place twice and let the idle period pass
//     but for a moment: the Program is the one the second edit left.
//  2. Let the moment pass: another Program stands in its place, and the next
//     request is answered from it without a load.
//  3. Edit again, end the input and let the idle period pass: the Program is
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
  // Two small edits stay far below a quarter of this, so only idleness rests them.
  ballast := make([]byte, 128<<20)
  defer runtime.KeepAlive(ballast)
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
    program := func() uintptr { return heldField(held, "program", reflect.Value.Pointer) }
    // Only a file to check gives the rested Program its checkers back.
    edit := func(text string) {
      if err := os.WriteFile(filepath.Join(root, "main.ts"), []byte(text), 0o644); err != nil {
        t.Fatal(err)
      }
      line, err := json.Marshal(request{Changed: []string{filepath.Join(root, "main.ts")}, Complete: true})
      if err != nil {
        t.Fatal(err)
      }
      if edited := ask(string(line)); edited.Declined || !edited.Telemetry.Reused || edited.Telemetry.ParsedFiles != 1 {
        t.Fatalf("the edit: %+v", edited)
      }
    }
    if first := ask("{}"); first.Declined || first.Telemetry.ProgramLoads != 1 {
      t.Fatalf("the build: %+v", first)
    }
    // The first edit also collects what the build left.
    edit("const main = 1.5;\n")
    edit("const main = 2;\n")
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
    edit("const main = 3;\n")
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
