package driver

import (
  "encoding/json"
  "errors"
  "maps"
  "os"
  "path/filepath"
  "reflect"
  "slices"
  "testing"

  "github.com/microsoft/typescript-go/shim/bundled"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestTransformGraphReplaysOnlyWhatAnEditCanMove verifies whose resolutions an
// updated graph asks again, and whom an answer that moved makes stale.
//
// A resident host keeps every output the graph does not call stale. A moved
// resolution that is missed serves output of the old module, and one of a global
// provider changes the types of files that import nothing.
//
//  1. Load three modules, a global provider and the declaration files they import,
//     and graph them: every importer is replayed and nothing failed. An update
//     without an edit is the same graph, and one that lacks a file replays it.
//  2. Put a source file before the declaration file of one module's import and
//     update the graph for the other module, then for this one: only the named
//     file is replayed, and only its own failure appears. A package that keeps
//     its file and changes its version moves its importer too.
//  3. Do so for the global provider: every file fails, also in the next update
//     that replays nothing.
//  4. Write the check document of the Program before and after the change, and ask
//     for its observations beside a content mapper's: only the unchanged Program
//     without a mapper is complete.
//
// @evidence contracts/testing.md#behavioral-verification A real Program is graphed, updated and written as a check document while its disk moves.
// @evidence contracts/testing.md#independent-expectations A source file wins over a declaration file of the same name, so the authored writes decide whose resolution moved.
// @evidence contracts/testing.md#distinguishing-cases The named and an unnamed importer, a module and a global provider, a replayed and a carried failure, and each reason for an incomplete population stand apart.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a project in memory whose disk answers are not cached. It writes two documents to its own folder.
func TestTransformGraphReplaysOnlyWhatAnEditCanMove(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"module":"esnext","moduleResolution":"bundler","types":[],"lib":["es5"],"skipDefaultLibCheck":true},"files":["src/one.ts","src/two.ts","src/three.ts","src/global.ts"]}`)
  write("src/one.ts", "import { first } from \"./first\";\nexport const one = first;\n")
  write("src/two.ts", "import { second } from \"./second\";\nexport const two = second;\n")
  write("src/three.ts", "import { third } from \"pkg\";\nexport const three = third;\n")
  write("node_modules/pkg/package.json", `{"name":"pkg","version":"1.0.0","types":"index.d.ts"}`)
  write("node_modules/pkg/index.d.ts", "export declare const third: number;\n")
  write("src/global.ts", "declare var shared: import(\"./shape\").Shape;\n")
  write("src/first.d.ts", "export declare const first: number;\n")
  write("src/second.d.ts", "export declare const second: number;\n")
  write("src/shape.d.ts", "export interface Shape { own: number }\n")
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: bundled.WrapFS(memoryDisk(root)), LinkedPlugins: &[]PluginEntry{}})
  if err != nil || program == nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  defer program.Close()

  folder := t.TempDir()
  document := func(name string) (graph, observations, complete bool) {
    t.Helper()
    file := filepath.Join(folder, name)
    if err := WriteCheckObservationsJSON(file, program); err != nil {
      t.Fatal(err)
    }
    text, err := os.ReadFile(file)
    if err != nil {
      t.Fatal(err)
    }
    var record struct {
      Graph                        *TransformGraph            `json:"graph"`
      CompilerObservations         map[string]json.RawMessage `json:"compilerObservations"`
      CompilerObservationsComplete bool                       `json:"compilerObservationsComplete"`
    }
    if err := json.Unmarshal(text, &record); err != nil {
      t.Fatalf("%v in %s", err, text)
    }
    return record.Graph != nil && len(record.Graph.Edges) == 8, len(record.CompilerObservations) != 0, record.CompilerObservationsComplete
  }
  if graph, observations, complete := document("stable.json"); !graph || !observations || !complete {
    t.Errorf("the document of a stable Program: graph %v, observations %v, complete %v", graph, observations, complete)
  }
  for name, mapped := range map[string]*Program{
    "a mapper's dependency": {inputObserver: program.inputObserver, mapperDependencies: []string{"schema.json"}},
    "a mapper's failure":    {inputObserver: program.inputObserver, mapperDependencyError: errors.New("refused")},
  } {
    if observations, complete := mapped.CompilerObservations(); len(observations) == 0 || complete {
      t.Errorf("%s: %d observations, complete %v", name, len(observations), complete)
    }
  }

  // moved lists the sources whose resolution failed. A path whose own state
  // changed is no source of the graph.
  moved := func(graph *TransformGraph) []string {
    var sources []string
    for _, source := range slices.Sorted(maps.Keys(graph.Edges)) {
      if graph.InputProofFailures[source] == string(inputledger.FailureResolutionChanged) {
        sources = append(sources, source)
      }
    }
    return sources
  }
  graph, replayed := newTransformGraph(program, root, nil, nil)
  if replayed != 4 || len(graph.InputProofFailures) != 0 {
    t.Fatalf("the first graph replayed %d files with the failures %v", replayed, graph.InputProofFailures)
  }
  if again, replayed := UpdateTransformGraph(program, root, nil, graph); replayed != 0 || !reflect.DeepEqual(again, graph) {
    t.Errorf("an update without an edit replayed %d files and moved the graph from %+v to %+v", replayed, graph, again)
  }
  unheld := *graph
  unheld.Edges = maps.Clone(graph.Edges)
  delete(unheld.Edges, "src/two.ts")
  if again, replayed := UpdateTransformGraph(program, root, nil, &unheld); replayed != 1 || !reflect.DeepEqual(again.Candidates, graph.Candidates) {
    t.Errorf("a file the last graph lacks was replayed %d times and gave %v", replayed, again.Candidates)
  }
  everyone := slices.Sorted(maps.Keys(graph.Edges))
  // An update asks nothing again about the types every file takes, so what the
  // last graph found out about them stays.
  refused := *graph
  refused.universal, refused.universalFailure = []string{"node_modules/@types"}, true
  if again, _ := UpdateTransformGraph(program, root, nil, &refused); !slices.Equal(moved(again), everyone) || !slices.Contains(again.ResolutionInputs, "node_modules/@types") {
    t.Errorf("a refused type discovery was forgotten for all but %q, with the inputs %v", moved(again), again.ResolutionInputs)
  }
  for _, step := range []struct {
    name, file, text string
    edited           []string
    replayed         int
    moved            []string
  }{
    {name: "an unnamed file moved", file: "src/first.ts", text: "export const first = 1;\n", edited: []string{"src/two.ts"}, replayed: 1},
    {name: "the moved file is named", edited: []string{"src/one.ts"}, replayed: 1, moved: []string{"src/one.ts"}},
    {name: "another file is named", edited: []string{"src/two.ts"}, replayed: 1, moved: []string{"src/one.ts"}},
    {name: "a package keeps its file and changes its version", file: "node_modules/pkg/package.json", text: `{"name":"pkg","version":"2.0.0","types":"index.d.ts"}`, edited: []string{"src/three.ts"}, replayed: 1, moved: []string{"src/one.ts", "src/three.ts"}},
    {name: "a global provider moved", file: "src/shape.ts", text: "export interface Shape { own: string }\n", edited: []string{"src/global.ts"}, replayed: 1, moved: everyone},
    {name: "nothing is named", replayed: 0, moved: everyone},
  } {
    if step.file != "" {
      write(step.file, step.text)
    }
    keys := map[string]struct{}{}
    for _, file := range step.edited {
      keys[file] = struct{}{}
    }
    graph, replayed = UpdateTransformGraph(program, root, keys, graph)
    if replayed != step.replayed || !slices.Equal(moved(graph), step.moved) {
      t.Errorf("%s: replayed %d files and failed %q, want %d and %q", step.name, replayed, moved(graph), step.replayed, step.moved)
    }
  }
  // The replays asked about the files that appeared, against what the load saw.
  for _, appeared := range []string{"src/first.ts", "src/shape.ts"} {
    if graph.InputProofFailures[appeared] == "" {
      t.Errorf("%s appeared among the candidates and is not refused: %v", appeared, graph.InputProofFailures)
    }
  }
  if graph, observations, complete := document("moved.json"); !graph || !observations || complete {
    t.Errorf("the document of a moved Program: graph %v, observations %v, complete %v", graph, observations, complete)
  }
}
