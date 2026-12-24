// Platform helper binary shipped by the per-OS `ttsc-*` packages.
//
// The real compiler and runner commands live in the JavaScript launchers so
// they can resolve the consuming project's `typescript` and
// plugin descriptors. This binary supplies version/platform metadata and the
// hidden commands the launchers start. `__watch` is the native Linux and Windows
// directory notification helper, and `__source-process` owns the processes that
// build a plugin.
//
// Both rest for as long as a watch or a build runs, so this program must not
// link TypeScript-Go: every process of it would hold what the compiler's
// packages initialize (samchon/ttsc#2902). The command that needs the compiler
// is `cmd/ttsc-compile`.
package main

import (
  "fmt"
  "io"
  "os"
  "runtime"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/internal/sourceprocess"
  "github.com/samchon/ttsc/packages/ttsc/internal/watchhelper"
)

var (
  // These values are overwritten by release builds through -ldflags. The
  // defaults keep local `go run` and fixture builds deterministic.
  version = "0.0.0-dev"
  commit  = "dev"
  date    = "unknown"
)

// command holds the streams of one invocation. main passes those of the process.
type command struct {
  stdin  io.Reader
  stdout io.Writer
  stderr io.Writer
}

func main() {
  os.Exit(command{stdin: os.Stdin, stdout: os.Stdout, stderr: os.Stderr}.run(os.Args[1:]))
}

// run dispatches CLI arguments for the platform helper binary. With no
// arguments it prints the help text. build/check print an explanatory error
// directing users to the JavaScript launcher instead of failing silently.
func (c command) run(args []string) int {
  if len(args) == 0 {
    printHelp(c.stdout)
    return 0
  }

  switch args[0] {
  case "-h", "--help", "help":
    printHelp(c.stdout)
    return 0
  case "-v", "--version", "version":
    printVersion(c.stdout)
    return 0
  case "__watch":
    // Hidden: it speaks a JSON protocol over stdio, not a CLI.
    return watchhelper.Run(c.stdin, c.stdout, c.stderr)
  case "__source-process":
    return sourceprocess.Run(args[1:], c.stdin, c.stdout, c.stderr)
  case "build", "check":
    fmt.Fprintf(
      c.stderr,
      "ttsc platform helper: %s is provided by the JavaScript ttsc CLI using the consuming project's typescript, or by a plugin-selected native sidecar.\n",
      args[0],
    )
    return 2
  default:
    fmt.Fprintf(c.stderr, "ttsc platform helper: unknown command %q\n", args[0])
    fmt.Fprintln(c.stderr, `ttsc platform helper: run "ttsc --help" through the JavaScript CLI for compiler usage.`)
    return 2
  }
}

func printVersion(w io.Writer) {
  fmt.Fprintf(
    w,
    "ttsc platform helper %s (commit %s, built %s, %s/%s, go %s)\n",
    version,
    commit,
    date,
    runtime.GOOS,
    runtime.GOARCH,
    runtime.Version(),
  )
}

func printHelp(w io.Writer) {
  fmt.Fprintln(w, strings.TrimSpace(`
ttsc platform helper.

This binary is a small compatibility helper shipped by @ttsc platform packages.
Compiler and runner commands are provided by the JavaScript ttsc/ttsx launchers,
which resolve the consuming project's typescript binary and any
plugin-selected native sidecar.

Usage:
  ttsc --version
`))
}
