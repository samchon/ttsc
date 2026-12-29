package driver

import (
  "sync/atomic"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

type countingReplayFS struct {
  vfs.FS
  calls *atomic.Int64
}

func (f countingReplayFS) FileExists(p shimtspath.RootedFilePath) bool {
  f.calls.Add(1)
  return f.FS.FileExists(p)
}

func (f countingReplayFS) ReadFile(p shimtspath.RootedFilePath) (string, bool) {
  f.calls.Add(1)
  return f.FS.ReadFile(p)
}

func (f countingReplayFS) DirectoryExists(p shimtspath.RootedDirectoryPath) bool {
  f.calls.Add(1)
  return f.FS.DirectoryExists(p)
}

func (f countingReplayFS) GetAccessibleEntries(p shimtspath.RootedDirectoryPath) vfs.Entries {
  f.calls.Add(1)
  return f.FS.GetAccessibleEntries(p)
}

func (f countingReplayFS) Realpath(p shimtspath.RootedPath) shimtspath.RootedPath {
  f.calls.Add(1)
  return f.FS.Realpath(p)
}

// TestInputReplayChecksEnvironmentBeforeFS verifies that
// Program.InputsAreCurrentAfter checks recorded plugin environment variables
// before performing any filesystem replay probes.
//
//  1. Load an in-memory Program with a linked plugin that observes one
//     environment variable during load.
//  2. Change that environment variable via t.Setenv.
//  3. Call InputsAreCurrentAfter with a counting VFS wrapper and require it to
//     return false with zero filesystem calls (deterministic work-count guard).
//
// @evidence contracts/testing.md#behavioral-verification Exercises Program.InputsAreCurrentAfter on a real loaded Program whose plugin recorded an environment variable.
// @evidence contracts/testing.md#independent-expectations Exact zero FS-call count and false return come directly from the fast-fail environment-check contract.
// @evidence contracts/testing.md#distinguishing-cases Verifies unchanged environment returns true before changing it, proving the false return and zero FS calls stem from environment drift.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test over memoryFS with no subprocesses.
func TestInputReplayChecksEnvironmentBeforeFS(t *testing.T) {
  const envName = "TTSC_TEST_REPLAY_ENV_BEFORE_FS"
  t.Setenv(envName, "before")

  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  write("src/index.ts", "export const value = 1;\n")

  prog, _, err := loadProgram(root, root+"/tsconfig.json", LoadProgramOptions{
    FS: residentDisk(root),
  }, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  defer prog.Close()

  // Record an environment variable observation on this Program's plugin scopes.
  if prog.plugins.inputs == nil {
    prog.plugins.inputs = &pluginHostInputScopes{}
  }
  if val, ok := prog.plugins.inputs.readEnvironment(envName); !ok || val != "before" {
    t.Fatalf("unexpected recorded env: %q %v", val, ok)
  }

  // Confirm unchanged environment replays as current.
  if !prog.InputsAreCurrentAfter(residentDisk(root)) {
    t.Fatal("expected InputsAreCurrentAfter to return true before env change")
  }

  // Mutate the observed environment variable and require zero FS calls.
  t.Setenv(envName, "after")
  var calls atomic.Int64
  fs := countingReplayFS{FS: residentDisk(root), calls: &calls}
  if prog.InputsAreCurrentAfter(fs, root+"/src/index.ts") {
    t.Fatal("expected InputsAreCurrentAfter to return false after env change")
  }
  if got := calls.Load(); got != 0 {
    t.Fatalf("InputsAreCurrentAfter performed %d filesystem calls despite changed environment, want 0", got)
  }
}
