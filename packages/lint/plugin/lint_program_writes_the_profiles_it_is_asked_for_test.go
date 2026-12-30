package main

import (
  "bytes"
  "os"
  "path/filepath"
  "reflect"
  "runtime/pprof"
  "strings"
  "testing"
)

// TestLintProgramWritesTheProfilesItIsAskedFor verifies that profiling never
// changes what the program answers and leaves whole files.
//
// The program ends through os.Exit. A profile that is still open then is an
// empty file, and a profile that cannot be written must not fail the check it
// was meant to measure.
//
//  1. Run a command without profiles, and with both. Require its exit code, its
//     arguments and complete profiles.
//  2. Name files in a folder that does not exist. Require both reasons and the
//     exit code.
//  3. Ask for a CPU profile while another one runs. Require the reason, and the
//     exit code and the heap profile all the same.
//  4. Serve a session that may be asked for heap snapshots.
//
// @evidence contracts/testing.md#behavioral-verification Runs the program's own function around an authored command and reads the files it leaves.
// @evidence contracts/testing.md#independent-expectations The environment variables ask for the files, the authored command decides the exit code, and pprof documents gzip-compressed profiles, whose first two bytes are fixed.
// @evidence contracts/testing.md#distinguishing-cases No profile, both, two that cannot be created and one that cannot start are separate, and every run has an exit code of its own.
// @evidence contracts/testing.md#execution-ownership The command is a function of this test, so no project is loaded and no process starts.
func TestLintProgramWritesTheProfilesItIsAskedFor(t *testing.T) {
  dir := t.TempDir()
  code := 40
  run := func(cpu, heap, want string, args ...string) {
    t.Helper()
    code++
    t.Setenv("TTSC_LINT_CPUPROFILE", cpu)
    t.Setenv("TTSC_LINT_MEMPROFILE", heap)
    var stderr bytes.Buffer
    var given []string
    got := runProfiled(args, func(args []string) int {
      given = args
      return code
    }, &stderr)
    if got != code || !reflect.DeepEqual(given, args) {
      t.Errorf("the command got %q and answered %d, want %q and %d", given, got, args, code)
    }
    if want == "" && stderr.Len() != 0 || !strings.Contains(stderr.String(), want) {
      t.Errorf("the program says %q, want %q", stderr.String(), want)
    }
  }
  whole := func(path string) {
    t.Helper()
    profile, err := os.ReadFile(path)
    if err != nil {
      t.Fatal(err)
    }
    if !bytes.HasPrefix(profile, []byte{0x1f, 0x8b}) {
      t.Errorf("%s holds no profile: %d bytes", filepath.Base(path), len(profile))
    }
  }

  run("", "", "", "check", "--cwd", dir)
  cpu, heap := filepath.Join(dir, "cpu.prof"), filepath.Join(dir, "heap.prof")
  run(cpu, heap, "", "check")
  whole(cpu)
  whole(heap)

  absent := filepath.Join(dir, "absent", "out.prof")
  run(absent, "", "cannot create cpuprofile", "check")
  run("", absent, "cannot create memprofile", "check")

  var running bytes.Buffer
  if err := pprof.StartCPUProfile(&running); err != nil {
    t.Fatal(err)
  }
  heap = filepath.Join(dir, "beside.prof")
  run(filepath.Join(dir, "second.prof"), heap, "pprof.StartCPUProfile: ", "check")
  pprof.StopCPUProfile()
  whole(heap)
  if !bytes.HasPrefix(running.Bytes(), []byte{0x1f, 0x8b}) {
    t.Error("the profile that was running first was stopped")
  }

  t.Setenv("TTSC_LINT_WATCH_HEAP_DIR", dir)
  run("", "", "", "check-serve")
}
