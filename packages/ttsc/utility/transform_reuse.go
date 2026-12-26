package utility

import (
  "crypto/sha256"
  "encoding/json"
  "os"
  "slices"
  "sync"
  "sync/atomic"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// transformGeneration is one project's committed state in a resident host: the
// Program a certified edit moves forward, and the answer its client holds.
//
// They differ after a failed generation. The client still holds the answer
// named id, and the Program already has the failed edit. A client's change set
// is relative to its answer, so it omits a file that went back to the text
// the answer saw. moved therefore names every file the Program advanced by
// since that answer, and the next advance reads them again too. A failed
// generation that loaded or reconstructed a Program drifted: that Program
// depends on inputs the answer did not name, so no change set relative to the
// answer describes it, and the next generation loads one.
type transformGeneration struct {
  session        *driver.Session
  args           []string
  cwd            string
  semanticConfig string
  // graph describes the session's Program.
  graph *driver.TransformGraph

  // id names answer. It is empty until a generation succeeds.
  id     string
  answer transformAnswer

  // moved holds the Program's names of the files it advanced by since the
  // answer named id, and drifted marks a Program loaded or reconstructed since
  // then.
  moved   []string
  drifted bool
}

// transformAnswer is what the host remembers of an answer it delivered: enough
// to tell which entries of the next one differ, without the printed text.
type transformAnswer struct {
  // A failed delivery can leave the current Program and arguments different
  // from those that produced the client's text and maps (#3243).
  sourceOnly   bool
  preamble     string
  prints       map[string]printedSource
  dependencies map[string][]string
  complete     []string
  graph        *driver.TransformGraph
}

// printedSource is the tree one output was printed from and a digest of its
// text and source map. The tree is only compared, so an idle host does not keep
// it for that (samchon/ttsc#2789).
type printedSource struct {
  file   weak.Pointer[shimast.SourceFile]
  digest [sha256.Size]byte
}

// transformRun carries one resident generation through transformProject.
type transformRun struct {
  // program is the Program an edit moved forward. Nil loads one.
  program *driver.Program
  // changed names the moved files by envelope key, moved by the Program's
  // own names, and graph describes the Program before them.
  changed map[string]struct{}
  moved   []string
  graph   *driver.TransformGraph
  // base is the answer the client holds, and wholeGraph keeps the graph out
  // of the difference. A nil base answers in full.
  base       *transformAnswer
  baseID     string
  wholeGraph bool

  // next and nextGraph receive this generation's answer and graph.
  next      transformAnswer
  nextGraph *driver.TransformGraph
  telemetry transformServeTelemetry
}

// transformDelta marks an envelope that lists only differences from the answer
// named Base.
//
// The sections of one entry per file (`typescript`, `sourceMaps`,
// `dependencies`, and the graph's `edges`, `candidates`, `inputObservations`,
// `inputHashes` and `inputRealpaths`) hold the entries that are new or
// different, and Removed lists the keys that left each section. A `typescript`
// entry replaces its file's source map too, so a missing map means the file has
// none. Same lists the list sections that equal Base's and were left out. Every
// other section is complete.
type transformDelta struct {
  Base    string              `json:"base"`
  Removed map[string][]string `json:"removed,omitempty"`
  Same    []string            `json:"same,omitempty"`
}

// transformOutput is one source of an answer under its envelope key, with the
// text and source map printed from its tree.
type transformOutput struct {
  key       string
  file      *shimast.SourceFile
  text      string
  sourceMap json.RawMessage
  digest    [sha256.Size]byte
}

// printSources returns the outputs the client does not hold yet, in the order
// of sources. A held tree needs no print only in the same output mode and
// with the same preamble for map correction. Any new print with the held
// digest is still omitted (samchon/ttsc#2162).
//
// The caller gives up sources so the pending and published lists can each
// reuse its storage. Workers fill the text and map of distinct entries.
func (run *transformRun) printSources(sources []transformOutput, workers int, print func(*transformOutput)) []transformOutput {
  pending := sources
  if run != nil && run.base != nil && run.base.sourceOnly == run.next.sourceOnly && run.base.preamble == run.next.preamble {
    pending = sources[:0]
    for _, source := range sources {
      if held, known := run.base.prints[source.key]; known && held.file == weak.Make(source.file) {
        run.next.prints[source.key] = held
      } else {
        pending = append(pending, source)
      }
    }
  }
  if len(pending) == 0 {
    return pending
  }
  var taken atomic.Int64
  var group sync.WaitGroup
  for range min(workers, len(pending)) {
    group.Go(func() {
      for index := taken.Add(1) - 1; index < int64(len(pending)); index = taken.Add(1) - 1 {
        output := &pending[index]
        print(output)
        if run != nil {
          output.digest = output.sum()
        }
      }
    })
  }
  group.Wait()
  if run == nil {
    return pending
  }
  run.telemetry.Prints += len(pending)
  published := pending[:0]
  for _, output := range pending {
    run.next.prints[output.key] = printedSource{file: weak.Make(output.file), digest: output.digest}
    if run.base != nil {
      if held, known := run.base.prints[output.key]; known && held.digest == output.digest {
        continue
      }
    }
    published = append(published, output)
  }
  return published
}

// sum digests the text and source map.
func (output *transformOutput) sum() (sum [sha256.Size]byte) {
  digest := sha256.New()
  // JSON holds no NUL byte, so the separator keeps the pair unambiguous.
  digest.Write(output.sourceMap)
  digest.Write([]byte{0})
  digest.Write([]byte(output.text))
  digest.Sum(sum[:0])
  return sum
}

// settle records the answer out holds and, when the client holds an earlier
// one, reduces out to the difference.
func (run *transformRun) settle(out *transformResult) {
  run.next.dependencies = out.Dependencies
  run.next.complete = out.DependenciesComplete
  run.next.graph = out.Graph
  base := run.base
  if base == nil {
    return
  }
  delta := &transformDelta{Base: run.baseID, Removed: map[string][]string{}}
  removedKeys(delta, "typescript", base.prints, run.next.prints)
  out.Dependencies = changedEntries(delta, "dependencies", base.dependencies, out.Dependencies, slices.Equal)
  out.DependenciesComplete = changedList(delta, "dependenciesComplete", base.complete, out.DependenciesComplete)
  if base.graph != nil && out.Graph != nil && !run.wholeGraph {
    graph := *out.Graph
    graph.Edges = changedEntries(delta, "graph.edges", base.graph.Edges, graph.Edges, slices.Equal)
    graph.Candidates = changedEntries(delta, "graph.candidates", base.graph.Candidates, graph.Candidates, slices.Equal)
    graph.InputObservations = changedEntries(delta, "graph.inputObservations", base.graph.InputObservations, graph.InputObservations, driver.TransformInputObservation.Equal)
    graph.InputHashes = changedEntries(delta, "graph.inputHashes", base.graph.InputHashes, graph.InputHashes, equalOptional)
    graph.InputRealpaths = changedEntries(delta, "graph.inputRealpaths", base.graph.InputRealpaths, graph.InputRealpaths, equalOptional)
    graph.Globals = changedList(delta, "graph.globals", base.graph.Globals, graph.Globals)
    graph.ResolutionInputs = changedList(delta, "graph.resolutionInputs", base.graph.ResolutionInputs, graph.ResolutionInputs)
    out.Graph = &graph
  }
  out.Delta = delta
}

// changedEntries returns next's entries that base lacks or holds differently,
// and records the keys that left.
func changedEntries[T any, M ~map[string]T](delta *transformDelta, section string, base, next M, equal func(T, T) bool) M {
  changed := M{}
  for key, value := range next {
    if held, found := base[key]; !found || !equal(held, value) {
      changed[key] = value
    }
  }
  removedKeys(delta, section, base, next)
  return changed
}

func removedKeys[T any](delta *transformDelta, section string, base, next map[string]T) {
  var removed []string
  for key := range base {
    if _, found := next[key]; !found {
      removed = append(removed, key)
    }
  }
  if len(removed) != 0 {
    slices.Sort(removed)
    delta.Removed[section] = removed
  }
}

func changedList(delta *transformDelta, section string, base, next []string) []string {
  if !slices.Equal(base, next) {
    return next
  }
  delta.Same = append(delta.Same, section)
  return nil
}

func equalOptional(left, right *string) bool {
  return left == right || left != nil && right != nil && *left == *right
}

// advance moves generation's Program to the change set request certifies. It
// returns nil when the request certifies none or the Program cannot follow it,
// and the caller loads a Program.
func (s *transformServeState) advance(generation *transformGeneration, request transformServeRequest, opts hostOptions) *transformRun {
  base := request.Generation
  if base == "" {
    base = request.ProgramGeneration
  }
  if generation == nil || generation.drifted || base == "" || base != generation.id ||
    !request.Complete || request.Invalidate || len(request.External) != 0 ||
    generation.cwd != s.current || !slices.Equal(generation.args, request.Args) {
    return nil
  }
  prog := generation.session.Program()
  // A named source can also be what the source preamble was made from, as a
  // banner configuration inside the project is. The certificate counts it as an
  // edit, and an advance keeps the preamble the Program was loaded with. The
  // comparison reads only what the preamble hooks read.
  if !prog.PreambleIsCurrent() {
    return nil
  }
  before := prog.ParsedFiles()
  // A file the Program moved by since the client's answer is read again: the
  // certificate, relative to that answer, omits it once it is back to the
  // answer's text.
  paths := slices.Concat(request.Changed, generation.moved)
  moved, updates, loads, reads, ok := generation.session.AdvanceContent(paths, os.Getenv("TTSC_COMPILATION_SNAPSHOT"))
  if !ok {
    return nil
  }
  run := &transformRun{program: prog, changed: map[string]struct{}{}, moved: moved, graph: generation.graph}
  for _, name := range moved {
    run.changed[apiOutputKey(opts.cwd, name)] = struct{}{}
  }
  run.telemetry = transformServeTelemetry{
    ProgramLoads: loads, ProgramUpdates: updates, SourceReads: reads,
    ParsedFiles: prog.ParsedFiles() - before,
  }
  return run
}
