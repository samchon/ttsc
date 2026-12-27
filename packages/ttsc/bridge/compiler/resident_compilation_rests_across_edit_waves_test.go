package compiler_test

import (
  "context"
  "fmt"
  "runtime"
  "strings"
  "sync"
  "testing"
  "weak"

  "github.com/microsoft/TypeScript/tsc/internal/vfs"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
)

// Verifies that rest releases each checked Program across partial and full
// replacements while retaining the correct reports for an equal save (#3063).
//
//  1. Load 34 modules so changing all but one still exceeds the update limit.
//  2. Introduce and repair one type error per edited module in each wave.
//  3. Observe the heap during each load, before checking and after the reply.
//  4. Rest, collect and check the saved diagnostics without another parse.
//
// @evidence contracts/testing.md#behavioral-verification The resident command checks real modules on an in-memory disk. Weak references track the checked Program across rest.
// @evidence contracts/testing.md#independent-expectations Each boolean assigned to a number requires TS2322. Unchanged inputs require no further checking. Heap readings include the test process and cannot establish a watch RSS limit.
// @evidence contracts/testing.md#distinguishing-cases A surviving checked source requires comparison. Replacing every module permits a fresh snapshot. Both cases cover failed checks and recovery.
// @evidence contracts/testing.md#execution-ownership This Go unit owns one disk and one resident compiler. Only the test collects between commands. No watcher or subprocess runs.
func TestResidentCompilationRestsAcrossEditWaves(t *testing.T) {
  project := newResidentProject(t, []string{"--noEmit"})
  project.configure(`"strict":true,"skipLibCheck":true,"declaration":false`)
  disk := &reloadDisk{residentDisk: project.disk}
  project.options.FS = disk
  var wave string
  sample := func(stage string) {
    var m runtime.MemStats
    runtime.ReadMemStats(&m)
    // HeapAlloc includes unswept objects until collection. Only the rested
    // sample follows an explicit collection. Idle spans can still occupy RAM.
    t.Logf("heap wave=%s stage=%s gc=%d alloc=%d inuse=%d idle_unreleased=%d released=%d",
      wave, stage, m.NumGC, m.HeapAlloc, m.HeapInuse, m.HeapIdle-m.HeapReleased, m.HeapReleased)
  }
  project.options.Start = func(options *ResidentCompilationOptions, fs vfs.FS) ResidentProcess {
    return waveProcess{command.Start(options, fs), sample}
  }
  project.host = NewResidentCompilation(project.options)
  paths := make([]string, 34)
  for i := range paths {
    paths[i] = fmt.Sprintf("/project/src/m%d.ts", i)
  }
  for _, step := range []struct {
    name, value    string
    edited, errors int
  }{
    {"initial", "0", 34, 0},
    {"partial-errors", "false", 33, 33},
    {"partial-repair", "1", 33, 0},
    {"full-errors", "false", 34, 34},
    {"full-repair", "2", 34, 0},
  } {
    wave = step.name
    for _, file := range paths[:step.edited] {
      project.disk.write(file, "export const x: number = "+step.value+";\n")
    }
    disk.onLibrary = sync.OnceFunc(func() { sample("library") })
    result := project.host.Compile(ResidentChange{Complete: true, Paths: paths[:step.edited]})
    disk.onLibrary = nil
    sample("reply")
    if result.Declined || !result.Loaded || (result.Status != 0) != (step.errors != 0) ||
      strings.Count(result.Output, "TS2322") != step.errors {
      t.Fatalf("%s: unexpected response: %+v", wave, result)
    }
    checked := weak.Make(project.program())
    project.disk.asked = nil
    project.host.Rest()
    runtime.GC()
    sample("rested")
    if checked.Value() != nil {
      t.Errorf("%s: the checked Program survived rest", wave)
    }
    wave = step.name + "-repeat"
    repeat := project.host.Compile(ResidentChange{Complete: true})
    if repeat.Declined || repeat.Loaded || repeat.Parsed != 0 || repeat.Checked != 0 ||
      repeat.Status != result.Status || repeat.Output != result.Output {
      t.Fatalf("%s: lost the saved result: %+v", wave, repeat)
    }
  }
}

type waveProcess struct {
  ResidentProcess
  sample func(string)
}

func (p waveProcess) Emit(ctx context.Context, emit ResidentEmit) (int, string) {
  p.sample("emit")
  return p.ResidentProcess.Emit(ctx, emit)
}
