// Command ttscgraph builds the checker-resolved code graph for a project. The
// one-shot `dump` command prints JSON; the internal `serve` command keeps an
// incremental compiler session resident for @ttsc/graph. MCP tools and schemas
// remain in the TypeScript package.
package main

import (
  "fmt"
  "io"
  "os"
  "runtime"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// Build metadata; overwritten via -ldflags in release builds.
var (
  version = "0.0.0-dev"
  commit  = "dev"
  date    = "unknown"
)

// command holds what one invocation reaches outside its own logic. main passes
// the streams and the folder of the process. read reads one file of a dumped
// project, for the compiler too; nil is os.ReadFile.
type command struct {
  stdin  io.Reader
  stdout io.Writer
  stderr io.Writer
  getwd  func() (string, error)
  read   func(string) ([]byte, error)
}

func main() {
  os.Exit(command{
    stdin:  os.Stdin,
    stdout: os.Stdout,
    stderr: os.Stderr,
    getwd:  os.Getwd,
  }.run(os.Args[1:]))
}

// run dispatches the top-level command and returns an exit code. Anything that
// is not help, version, dump, or the internal serve protocol prints usage and
// exits 2; serving MCP itself remains the launcher's job.
func (c command) run(args []string) int {
  if len(args) > 0 {
    switch args[0] {
    case "-h", "--help", "help":
      printHelp(c.stdout)
      return 0
    case "-v", "--version", "version":
      printVersion(c.stdout)
      return 0
    case "dump":
      return c.runDump(args[1:], graph.RunGit)
    case "serve":
      return c.runServe(args[1:], nativeServeHost())
    }
  }
  printHelp(c.stderr)
  return 2
}

// printVersion names the build and the TypeScript compiler it links, which is
// how a platform package's per-target producers tell themselves apart.
func printVersion(w io.Writer) {
  fmt.Fprintf(
    w,
    "ttscgraph %s (commit %s, built %s, typescript %s, %s/%s, go %s)\n",
    version,
    commit,
    date,
    graph.TypescriptVersion(),
    runtime.GOOS,
    runtime.GOARCH,
    runtime.Version(),
  )
}

func printHelp(w io.Writer) {
  fmt.Fprintln(w, strings.TrimSpace(`
ttscgraph — checker-resolved code graph for ttsc.

Builds the project's code graph as JSON or keeps an incremental compiler session
for the @ttsc/graph launcher. The MCP tools live in @ttsc/graph, not here.

Usage:
  ttscgraph dump [--cwd <dir>] [--tsconfig <path>] [--pretty] > graph.json
  ttscgraph serve [--cwd <dir>] [--tsconfig <path>]
  ttscgraph --version
  ttscgraph --help

Dump:
  dump                 Build the whole graph and print it as JSON to stdout, then
                       exit. Every node and edge, none of the MCP response caps.
  --cwd <dir>          Project root (defaults to the process working directory).
  --tsconfig <path>    Project tsconfig path (default: tsconfig.json).
  --pretty             Indent the JSON output.
  --runExternalCode    Allow TypeScript 7.1 content mappers; an explicit
                       =false overrides inherited compiler permission.

Serve:
  serve                Internal newline-delimited snapshot protocol used by
                       @ttsc/graph. Keeps the compiler Program resident, applies
                       source edits incrementally, and reloads on structural
                       project changes.
  --runExternalCode    Same invocation-scoped permission as dump; retained
                       across every resident project reload.
`))
}
