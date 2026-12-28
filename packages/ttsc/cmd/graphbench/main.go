// Command graphbench measures @ttsc/graph against a real project: how long the
// resident Program takes to load, how long graph extraction takes on top of that
// already-built Program, how many nodes and edges result, and the codegraph-style
// "fair coverage" (share of symbol-bearing source files with at least one
// resolved cross-file edge). It prints one JSON line so an orchestrator can run
// it N times and take medians.
//
// Counts and coverage are deterministic; timings are indicative and only
// meaningful on a quiet host (see .agents/skills/benchmark/SKILL.md).
package main

import (
  "encoding/json"
  "errors"
  "flag"
  "fmt"
  "io"
  "os"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

type metrics struct {
  Project       string         `json:"project"`
  LoadMs        float64        `json:"loadMs"`
  BuildMs       float64        `json:"buildMs"`
  BuildShare    float64        `json:"buildShareOfLoad"`
  SourceFiles   int            `json:"sourceFiles"`
  Nodes         int            `json:"nodes"`
  ExternalNodes int            `json:"externalNodes"`
  Edges         map[string]int `json:"edges"`
  // EdgeVocabulary names which of the three edge-kind vocabularies Edges is
  // keyed by, so a reader comparing these numbers against a dump does not
  // compare the wrong things. Build produces *internal* kinds; a dump carries
  // finer *wire* kinds (value-call splits into calls/instantiates/renders);
  // the viewer folds wire kinds onto *display* families.
  EdgeVocabulary string  `json:"edgeVocabulary"`
  TotalEdges     int     `json:"totalEdges"`
  SymbolFiles    int     `json:"symbolFiles"`
  CoveredFiles   int     `json:"coveredFiles"`
  Coverage       float64 `json:"coverage"`
}

func main() {
  os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

// run measures one project and returns the exit code: 0 also after a request
// for help, 1 without a measurement and 2 for flags it refuses.
func run(args []string, stdout, stderr io.Writer) int {
  fs := flag.NewFlagSet("graphbench", flag.ContinueOnError)
  fs.SetOutput(stderr)
  cwd := fs.String("cwd", ".", "project root")
  tsconfig := fs.String("tsconfig", "tsconfig.json", "tsconfig path, relative to cwd")
  if err := fs.Parse(args); errors.Is(err, flag.ErrHelp) {
    return 0
  } else if err != nil {
    return 2
  }

  loadStart := time.Now()
  prog, diagnostics, err := driver.LoadProgram(*cwd, *tsconfig, driver.LoadProgramOptions{})
  loadMs := time.Since(loadStart).Seconds() * 1000
  if err != nil {
    fmt.Fprintf(stderr, "graphbench: could not load %s/%s: %v\n", *cwd, *tsconfig, err)
    return 1
  }
  if prog == nil {
    fmt.Fprintf(stderr, "graphbench: could not load %s/%s\n", *cwd, *tsconfig)
    driver.WritePrettyDiagnostics(stderr, diagnostics, *cwd)
    return 1
  }
  defer func() { _ = prog.Close() }()

  buildStart := time.Now()
  g := graph.Build(prog)
  buildMs := time.Since(buildStart).Seconds() * 1000

  m := summarize(g, len(prog.SourceFiles()))
  m.Project = *cwd
  m.LoadMs = loadMs
  m.BuildMs = buildMs
  if loadMs > 0 {
    m.BuildShare = buildMs / loadMs
  }

  if err := json.NewEncoder(stdout).Encode(m); err != nil {
    fmt.Fprintf(stderr, "graphbench: %v\n", err)
    return 1
  }
  return 0
}

// summarize reduces a built graph to the reported metrics: node and external
// counts, edges per kind, and fair coverage (workspace files holding at least one
// node that an edge connects to a node in another file).
func summarize(g *graph.Graph, sourceFiles int) metrics {
  // Seeded with every kind Build can produce, so a family that happened not to
  // occur reports 0 rather than vanishing from the object; a map grown on first
  // sight would make the reported shape depend on the project measured.
  edges := map[string]int{}
  for _, kind := range graph.EdgeKinds() {
    edges[string(kind)] = 0
  }
  for _, edge := range g.Edges {
    edges[string(edge.Kind)]++
  }

  fileOf := make(map[string]string, len(g.Nodes))
  symbolFiles := map[string]bool{}
  external := 0
  for id, node := range g.Nodes {
    fileOf[id] = node.File
    if node.External {
      external++
      continue
    }
    symbolFiles[node.File] = true
  }

  coveredFiles := map[string]bool{}
  for _, edge := range g.Edges {
    from, to := fileOf[edge.From], fileOf[edge.To]
    if from == "" || to == "" || from == to {
      continue
    }
    if symbolFiles[from] {
      coveredFiles[from] = true
    }
    if symbolFiles[to] {
      coveredFiles[to] = true
    }
  }

  coverage := 0.0
  if len(symbolFiles) > 0 {
    coverage = float64(len(coveredFiles)) / float64(len(symbolFiles))
  }

  return metrics{
    SourceFiles:    sourceFiles,
    Nodes:          len(g.Nodes),
    ExternalNodes:  external,
    Edges:          edges,
    EdgeVocabulary: "internal",
    TotalEdges:     len(g.Edges),
    SymbolFiles:    len(symbolFiles),
    CoveredFiles:   len(coveredFiles),
    Coverage:       coverage,
  }
}
