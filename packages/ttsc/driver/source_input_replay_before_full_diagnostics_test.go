package driver

import (
  "crypto/sha256"
  "fmt"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
)

// TestSourceInputReplayBeforeFullDiagnostics verifies that a host can check
// projected source inputs without first asking for every diagnostic (#3506).
//
//  1. Load a single projected file under an invocation snapshot.
//  2. Check the source digest and replay the original and edited text.
//  3. Repeat after a selected query and then after the full report.
//
// @evidence contracts/testing.md#behavioral-verification A loaded Program reports its compiler observations and replays them with and without an edit hint.
// @evidence contracts/testing.md#independent-expectations The authored text determines the digest. Changing only that text must invalidate reuse.
// @evidence contracts/testing.md#distinguishing-cases All three query states require the same proof. A changed hinted source must reject without reading the config.
// @evidence contracts/testing.md#execution-ownership Go discovers this driver unit over an in-memory compiler disk and one temporary snapshot. It starts no external host.
func TestSourceInputReplayBeforeFullDiagnostics(t *testing.T) {
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  const text = "export const value = 1;\n"
  name := write("src/a.ts", text)
  document := residentFixtureWriter(t, t.TempDir())("inputs.json", `{"version":1,"id":"inputs","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`)
  t.Setenv("TTSC_COMPILATION_SNAPSHOT", document)
  t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", "0")
  projected := 0
  session := openResidentSession(t, root, LoadProgramOptions{SourceOutput: true, LinkedPlugins: &[]PluginEntry{
    {Name: "projecting", Stage: "transform", Plugin: countedProjection{files: &projected}},
  }})
  defer session.Close()
  program := session.Program()
  files := program.SourceFiles()
  if len(files) != 1 || projected != 1 {
    t.Fatalf("projected %d of %d files, want one", projected, len(files))
  }
  check := func(stage string, whole bool) {
    t.Helper()
    observations, complete := program.CompilerObservations()
    read := observations[filepath.Clean(name)].ReadFile
    if !complete || read == nil || !read.OK || read.Hash != fmt.Sprintf("%x", sha256.Sum256([]byte(text))) {
      t.Errorf("%s lost the projected source read, complete=%t read=%+v", stage, complete, read)
    }
    if !program.InputsAreCurrent(residentDisk(root)) || !program.InputsAreCurrentAfter(residentDisk(root), name) {
      t.Errorf("%s rejected the original text", stage)
    }
    write("src/a.ts", "export const value = 2;\n")
    if program.InputsAreCurrent(residentDisk(root)) {
      t.Errorf("%s reused a changed projected source", stage)
    }
    counted := askedDisk{FS: residentDisk(root), asked: map[tspath.RootedFilePath]int{}}
    if program.InputsAreCurrentAfter(counted, name, name) || len(counted.asked) != 1 || counted.asked[tspath.RootedFilePath(name)] == 0 {
      t.Errorf("%s failed to reject the edit by its own input, asked %v", stage, counted.asked)
    }
    write("src/a.ts", text)
    if (program.wholeDiagnosticsOf == program.TSProgram) != whole {
      t.Errorf("%s changed the scope of the cached report", stage)
    }
  }
  check("load", false)
  if diagnostics := program.DiagnosticsForFiles(files); len(diagnostics) != 0 {
    t.Fatalf("selected diagnostics = %v", diagnostics)
  }
  check("selected query", false)
  if diagnostics := program.Diagnostics(); len(diagnostics) != 0 {
    t.Fatalf("full diagnostics = %v", diagnostics)
  }
  check("whole query", true)
}
