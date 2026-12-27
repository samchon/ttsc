package compileserve

import (
  "bufio"
  "encoding/json"
  "io"
  "os"
  "path/filepath"
  "reflect"
  "runtime"
  "testing"
  "testing/synctest"

  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestLoadedProgramRestsWithItsAnswer verifies the host gives up the types of a
// finished load and collects them without waiting to be idle, so that edits
// which follow at once do not fill the heap that check allowed (#3442). Edits
// in place are collected once they left enough behind together (#3445).
//
//  1. Load a project: its answer collects nothing, because the launcher prints
//     the first report meanwhile (#3447), and neither does a question about
//     it. Edit its source: that answer rests the Program and collects for both.
//  2. Edit the source in place again and ask for lookups: neither collects,
//     and the edit keeps its checkers.
//  3. Hold 128 MiB, so that a quarter of the live heap lies between 32 and
//     48 MiB, and allocate 24 MiB before each of two more edits: only the
//     second one rests and collects. A small edit after them does not.
//  4. Load again over the held Program: one collection comes from the
//     comparison and one from the answer. A declined line collects nothing.
//
// @evidence contracts/testing.md#behavioral-verification The actual request loop answers over pipes. The runtime's own counter of forced collections and the compilation's state are read after each answer.
// @evidence contracts/testing.md#independent-expectations Only a load leaves the types of a whole check. The first one leaves them to the edit after it, and a later one collects by itself. The test allocates the garbage of larger edits, and its ballast fixes the share of the live heap. The bubble's clock stands still, so the idle release cannot supply one.
// @evidence contracts/testing.md#distinguishing-cases A host that waits for idleness collects nothing after the first edit. One that collects after every load is caught by the first. One that collects after every answer is caught by the edit in place, the lookups, the first 24 MiB and the declined line. One that never collects between loads fails on the second 24 MiB, and one that does not count anew on the edit after them.
// @evidence contracts/testing.md#execution-ownership In-package Go unit in a synctest bubble over a temporary project. No process starts, and the bubble joins every collection before it is counted.
func TestLoadedProgramRestsWithItsAnswer(t *testing.T) {
  root := t.TempDir()
  config := filepath.Join(root, "tsconfig.json")
  source := filepath.Join(root, "main.ts")
  write := func(file, text string) {
    t.Helper()
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  write(config, `{"compilerOptions":{"noLib":true,"types":[],"noEmit":true},"files":["main.ts"]}`)
  write(source, "const main = 1;\n")
  edit, err := json.Marshal(request{Changed: []string{source}, Complete: true})
  if err != nil {
    t.Fatal(err)
  }
  ballast := make([]byte, 128<<20)
  defer runtime.KeepAlive(ballast)
  forced := func() uint32 {
    var stats runtime.MemStats
    runtime.ReadMemStats(&stats)
    return stats.NumForcedGC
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
    // The whole line is taken, so the host is past its write.
    lines := bufio.NewReader(answers)
    for _, step := range []struct {
      name, line, text string
      allocated        int
      loads            int
      rested           bool
      collections      uint32
      declined         bool
    }{
      {name: "first load", line: "{}", loads: 1},
      {name: "lookups of the load", line: `{"lookups":true}`, loads: 1},
      {name: "first edit", line: string(edit), text: "const main = 1.5;\n", loads: 1, rested: true, collections: 1},
      {name: "edit in place", line: string(edit), text: "const main = 2;\n", loads: 1},
      {name: "lookups", line: `{"lookups":true}`, loads: 1},
      {name: "edit after 24 MiB", line: string(edit), text: "const main = 3;\n", allocated: 24 << 20, loads: 1},
      {name: "edit after 48 MiB", line: string(edit), text: "const main = 4;\n", allocated: 24 << 20, loads: 1, rested: true, collections: 1},
      {name: "edit after a collection", line: string(edit), text: "const main = 5;\n", loads: 1},
      {name: "load over the held Program", line: `{"invalidate":true}`, text: "const main = 6;\n", loads: 2, rested: true, collections: 2},
      {name: "no request", line: "no request", loads: 2, declined: true},
    } {
      if step.text != "" {
        write(source, step.text)
      }
      spentByTheTest = make([]byte, step.allocated)
      spentByTheTest = nil
      before := forced()
      if _, err := io.WriteString(requests, step.line+"\n"); err != nil {
        t.Fatal(err)
      }
      line, err := lines.ReadBytes('\n')
      if err != nil {
        t.Fatal(err)
      }
      var answer response
      if err := json.Unmarshal(line, &answer); err != nil {
        t.Fatal(err)
      }
      synctest.Wait()
      if answer.Declined != step.declined || answer.Telemetry.ProgramLoads != step.loads {
        t.Fatalf("%s: unexpected answer: %+v", step.name, answer)
      }
      if collections := forced() - before; collections != step.collections {
        t.Errorf("%s: %d forced collections, want %d", step.name, collections, step.collections)
      }
      if step.declined {
        continue
      }
      if rested := reflect.ValueOf(held.compilation).Elem().FieldByName("rested").Bool(); rested != step.rested {
        t.Errorf("%s: rested=%t, want %t", step.name, rested, step.rested)
      }
    }
    if err := requests.Close(); err != nil {
      t.Fatal(err)
    }
    if code := <-done; code != 0 {
      t.Errorf("exit status %d", code)
    }
  })
}

// spentByTheTest makes the compiler allocate on the heap what is dropped at once.
var spentByTheTest []byte
