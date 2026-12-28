// Command @ttsc/lint is the native backend for the `@ttsc/lint` plugin.
//
// The plugin host (ttsc / ttsx) spawns this binary with a subcommand such as
// `check`, `fix`, `format`, `build` or `transform`. `runWithIO` in
// `linthost/dispatch.go` names every one, with those of the editor protocol and
// of the resident hosts.
//
// Diagnostics share the renderer with tsgo's own output, so warnings come
// out yellow, errors come out red, and the trailing `Found N errors`
// summary is consistent with `tsc --noEmit`.
//
// Behavior lives in the sibling `linthost` library package. This binary is a
// thin wrapper so out-of-process consumers (the native CLI here) and
// in-process consumers (the ttsc.dev playground wasm) share the same
// dispatch surface.
package main

import (
  "fmt"
  "io"
  "os"
  "runtime/pprof"

  "github.com/samchon/ttsc/packages/lint/internal/heapprofile"
  "github.com/samchon/ttsc/packages/lint/linthost"
)

func main() {
  os.Exit(runProfiled(os.Args[1:], linthost.Main, os.Stderr))
}

// runProfiled runs the command and returns its exit code, whatever becomes of
// the profiles that were asked for.
//
// TTSC_LINT_CPUPROFILE names a file that records where the lint engine spends
// its time on a real project, and TTSC_LINT_MEMPROFILE one for the heap that is
// live at the end. Both are complete when runProfiled returns, because os.Exit
// skips the deferred calls of its caller.
func runProfiled(args []string, command func([]string) int, stderr io.Writer) int {
  var profileFile *os.File
  if path := os.Getenv("TTSC_LINT_CPUPROFILE"); path != "" {
    f, err := os.Create(path)
    if err != nil {
      fmt.Fprintf(stderr, "@ttsc/lint: cannot create cpuprofile %q: %v\n", path, err)
    } else if err := pprof.StartCPUProfile(f); err != nil {
      fmt.Fprintf(stderr, "@ttsc/lint: pprof.StartCPUProfile: %v\n", err)
      f.Close()
    } else {
      profileFile = f
    }
  }
  stopWatchHeapProfiles := heapprofile.Watch(args)
  code := command(args)
  if stopWatchHeapProfiles != nil {
    stopWatchHeapProfiles()
  }
  if profileFile != nil {
    pprof.StopCPUProfile()
    profileFile.Close()
  }
  if path := os.Getenv("TTSC_LINT_MEMPROFILE"); path != "" {
    f, err := os.Create(path)
    if err != nil {
      fmt.Fprintf(stderr, "@ttsc/lint: cannot create memprofile %q: %v\n", path, err)
    } else {
      if err := heapprofile.Write(f); err != nil {
        fmt.Fprintf(stderr, "@ttsc/lint: pprof.WriteHeapProfile: %v\n", err)
      }
      f.Close()
    }
  }
  return code
}
