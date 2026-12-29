//go:build !js

// Command ttsc-wasm is the non-wasm sanity entrypoint for `@ttsc/wasm`.
//
// The package has a separate GOOS=js GOARCH=wasm browser entry consumed by
// `bootTtsc`. For native targets we expose a minimal CLI so
// `go run ./cmd/ttsc-wasm` exercises the same host helpers without needing
// the browser MemFS bridge.
package main

import (
  "fmt"
  "io"
  "os"
  "path/filepath"
  "runtime"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// Build metadata. Overridden via -ldflags from build/build-wasm.cjs.
var (
  version = "0.0.0-dev"
  commit  = "dev"
  date    = "unknown"
)

func main() {
  os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

// run dispatches the first argument as a subcommand and returns the status of
// the process.
func run(args []string, stdout, stderr io.Writer) int {
  if len(args) == 0 {
    printHelp(stdout)
    return 0
  }
  switch args[0] {
  case "-h", "--help", "help":
    printHelp(stdout)
    return 0
  case "-v", "--version", "version":
    printVersion(stdout)
    return 0
  case "build":
    return runProject(host.Build, args, stdout, stderr)
  case "check":
    return runProject(host.Check, args, stdout, stderr)
  case "transform":
    return runProject(host.Transform, args, stdout, stderr)
  default:
    fmt.Fprintf(stderr, "ttsc-wasm: unknown command %q\n", args[0])
    printHelp(stderr)
    return 2
  }
}

// runProject answers the command args[0] and writes its JSON result to stdout.
// Code 3 reports a result that could not be written, whatever the compiler
// found.
func runProject(answer func(cwd, tsconfig string) ([]byte, int, error), args []string, stdout, stderr io.Writer) int {
  data, code, err := answer(parseProject(args[1:]))
  if err != nil {
    fmt.Fprintf(stderr, "ttsc-wasm %s: %v\n", args[0], err)
    return code
  }
  if _, err := stdout.Write(append(data, '\n')); err != nil {
    fmt.Fprintf(stderr, "ttsc-wasm %s: write result: %v\n", args[0], err)
    return 3
  }
  return code
}

// parseProject extracts --cwd and --tsconfig from args, defaulting to the
// process working directory and "tsconfig.json" respectively. Both the
// `--flag value` and `--flag=value` forms are accepted. The host takes absolute
// directories only, so a relative one is resolved here.
func parseProject(args []string) (string, string) {
  cwd, _ := os.Getwd()
  tsconfig := "tsconfig.json"
  const cwdPrefix = "--cwd="
  const tsconfigPrefix = "--tsconfig="
  for i := 0; i < len(args); i++ {
    arg := args[i]
    switch {
    case arg == "--cwd" && i+1 < len(args):
      cwd = args[i+1]
      i++
    case len(arg) > len(cwdPrefix) && arg[:len(cwdPrefix)] == cwdPrefix:
      cwd = arg[len(cwdPrefix):]
    case arg == "--tsconfig" && i+1 < len(args):
      tsconfig = args[i+1]
      i++
    case len(arg) > len(tsconfigPrefix) && arg[:len(tsconfigPrefix)] == tsconfigPrefix:
      tsconfig = arg[len(tsconfigPrefix):]
    }
  }
  if absolute, err := filepath.Abs(cwd); err == nil {
    cwd = absolute
  }
  return cwd, tsconfig
}

// printHelp writes the usage summary to w.
func printHelp(w io.Writer) {
  fmt.Fprintln(w, "Usage: ttsc-wasm <command> [--cwd=<dir>] [--tsconfig=<path>]")
  fmt.Fprintln(w, "Commands:")
  fmt.Fprintln(w, "  build       compile a project and print the JSON result")
  fmt.Fprintln(w, "  check       type-check a project without emit")
  fmt.Fprintln(w, "  transform   return every source file the program saw")
  fmt.Fprintln(w, "  version     print version banner")
}

// printVersion writes the build metadata banner to w.
func printVersion(w io.Writer) {
  fmt.Fprintf(
    w,
    "ttsc-wasm %s (commit %s, built %s, %s/%s, go %s)\n",
    version,
    commit,
    date,
    runtime.GOOS,
    runtime.GOARCH,
    runtime.Version(),
  )
}
