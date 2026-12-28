// Command graphdump builds the @ttsc/graph code graph for a project and prints
// the entire graph (every node and every edge, with none of the MCP response
// caps) as one JSON document. It is the repo-internal one-shot used by the
// benchmark graph viewer pipeline; the shipped equivalent is `ttscgraph dump`.
// Both use the shared buffered dump encoder and report output failures.
package main

import (
  "errors"
  "flag"
  "fmt"
  "io"
  "os"
  "path/filepath"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// command holds the streams of one invocation. main passes those of the process,
// as the shipped sibling in cmd/ttscgraph does.
type command struct {
  stdout io.Writer
  stderr io.Writer
}

func main() {
  os.Exit(command{stdout: os.Stdout, stderr: os.Stderr}.run(os.Args[1:], graph.RunGit))
}

// preparedCommand owns one loaded Program and the sibling command's deliberately
// limited producer claims.
type preparedCommand struct {
  command
  program  *driver.Program
  built    *graph.Graph
  root     string
  tsconfig string
  texts    map[string]string
  origin   graph.DumpOrigin
  pretty   bool
}

// run joins the membership git answers with this command's prepared graph and owns
// its Program until streaming serialization has completed or failed.
func (c command) run(args []string, git graph.GitCommand) int {
  prepared, code := c.prepare(args)
  if prepared == nil {
    return code
  }
  defer func() { _ = prepared.program.Close() }()
  return prepared.encode(graph.GitIgnoredFiles(prepared.root, prepared.built, git))
}

// prepare parses the real grammar and constructs the capability origin from this
// actual compiler consumer. Successful callers own the Program close.
func (c command) prepare(args []string) (*preparedCommand, int) {
  fs := flag.NewFlagSet("graphdump", flag.ContinueOnError)
  fs.SetOutput(c.stderr)
  cwd := fs.String("cwd", ".", "project root")
  tsconfig := fs.String("tsconfig", "tsconfig.json", "tsconfig path, relative to cwd")
  pretty := fs.Bool("pretty", false, "indent the JSON output")
  if err := fs.Parse(args); err != nil {
    // `-h` asks for the usage this just printed, so it is a request that
    // succeeded rather than an argument that failed.
    if errors.Is(err, flag.ErrHelp) {
      return nil, 0
    }
    return nil, 2
  }

  // Resolve the project root the same way LoadProgram does (absolute, then
  // tsgo-normalized) so the dump path mapper receives the same canonical root
  // grammar and drive-letter case as the compiler's source paths.
  root := *cwd
  if abs, err := filepath.Abs(root); err == nil {
    root = abs
  }
  root = shimtspath.ResolvePath(root)

  prog, diagnostics, err := driver.LoadProgram(root, *tsconfig, driver.LoadProgramOptions{})
  if err != nil {
    fmt.Fprintf(c.stderr, "graphdump: could not load %s/%s: %v\n", root, *tsconfig, err)
    return nil, 1
  }
  if prog == nil {
    fmt.Fprintf(c.stderr, "graphdump: could not load %s/%s\n", root, *tsconfig)
    driver.WritePrettyDiagnostics(c.stderr, diagnostics, root)
    return nil, 1
  }

  g := graph.Build(prog)
  texts := graph.SourceTexts(prog)
  // The viewer pipeline reduces nodes and edges and never asks whether the build
  // universe moved or whether the disk still matches, so this tool pays for
  // neither. It names its producer and digests what the checker read, and it
  // declares exactly that and no more: a reader learns the universe and the disk
  // digests are absent, rather than reading an empty universe as "nothing
  // changed" or an empty diskDigest as "the file could not be read". The shipped
  // `ttscgraph dump` is the one that proves the whole contract.
  origin := graph.DumpOrigin{
    Provenance: graph.NewProvenance(
      // No version: this tool is built from the tree on demand and never
      // stamped, and an invented one would be worse than an absent one.
      graph.Producer{Tool: "graphdump", Typescript: graph.TypescriptVersion()},
      // The declaration walk is the shipped one, so this dump carries every
      // documentation tag and must say so: under the capability contract an
      // absent claim means the producer never looked, which would make a
      // consumer read a tagged declaration as citing nothing.
      []string{graph.CapabilitySourceDigests, graph.CapabilityDocTags},
      nil,
      nil,
      texts,
      nil,
    ),
  }
  return &preparedCommand{command: c, program: prog, built: g, root: root, tsconfig: *tsconfig, texts: texts, origin: origin, pretty: *pretty}, 0
}

// encode consumes evaluated membership while preserving this command's actual
// producer capability authority and streaming serialization diagnostics.
func (prepared *preparedCommand) encode(ignored map[string]bool) int {
  if err := graph.EncodeDump(prepared.stdout, prepared.built, prepared.root, prepared.tsconfig, ignored, prepared.texts, prepared.origin, prepared.pretty); err != nil {
    fmt.Fprintf(prepared.stderr, "graphdump: %v\n", err)
    return 1
  }
  return 0
}
