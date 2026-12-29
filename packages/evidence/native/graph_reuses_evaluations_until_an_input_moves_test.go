package evidence

import (
  "encoding/json"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/samchon/ttsc/packages/lint/rule"
)

// residentGraph runs the graph rule the way a resident host does: it keeps a
// result while the rule accepts the moved sources and the recorded reads stand.
type residentGraph struct {
  t    *testing.T
  root string
  // files holds the project in memory; nil leaves it on the disk.
  files    memoryInputs
  options  json.RawMessage
  sources  map[string]*shimast.SourceFile
  changes  rule.ProjectSourceChanges
  trace    *rule.ProjectInputTrace
  reporter *capturedProjectReporter
  // bridge answers for Prisma and Swagger. The zero value cannot be asked.
  bridge evidenceBridgeEdge
  // memory keeps what the bridge answered, for this graph alone.
  memory evidenceMemory
  // host receives the reads below the trace; nil reads the project alone.
  host rule.ProjectInputReader
  // unresolved leaves the host without physical paths.
  unresolved bool
  // modules maps a specifier to the file the Program resolved it to.
  modules map[string]string
}

// newResidentGraph starts a project whose files exist in memory only.
func newResidentGraph(t *testing.T) *residentGraph {
  project := newMemoryProject("", nil)
  return &residentGraph{t: t, root: project.root, files: project.inputs, sources: map[string]*shimast.SourceFile{}, memory: project.memory}
}

// stored reads the project itself, below every host; nil means the disk.
func (g *residentGraph) stored() rule.ProjectInputReader {
  if g.files == nil {
    return nil
  }
  return g.files
}

func (g *residentGraph) reader() evidenceInputReader {
  return evidenceInputReader{host: g.stored()}
}

func (g *residentGraph) schemaDigest(files []string) string {
  return prismaContentDigest(g.root, files, newPrismaCapture(evidenceSession{inputs: g.reader()}))
}

func (g *residentGraph) documentDigest(source string) string {
  return swaggerContentDigest(g.root, source, g.reader())
}

// resolved answers ProjectContext.ResolvedModule for the sources.
func (g *residentGraph) resolved(importer, specifier string) (string, bool) {
  target, ok := g.modules[specifier]
  for _, source := range g.sources {
    if string(source.FileName()) == importer {
      return filepath.ToSlash(g.path(target)), ok
    }
  }
  return "", false
}

func (g *residentGraph) path(relative string) string {
  return filepath.Join(g.root, filepath.FromSlash(relative))
}

func (g *residentGraph) write(relative, content string) {
  g.t.Helper()
  if g.files != nil {
    g.files.write(g.path(relative), content)
    return
  }
  if err := os.MkdirAll(filepath.Dir(g.path(relative)), 0o755); err != nil {
    g.t.Fatal(err)
  }
  if err := os.WriteFile(g.path(relative), []byte(content), 0o644); err != nil {
    g.t.Fatal(err)
  }
}

func (g *residentGraph) remove(relative string) {
  g.files.remove(g.path(relative))
}

// source writes a file and puts its new text into the Program.
func (g *residentGraph) source(relative, content string) {
  g.t.Helper()
  g.write(relative, content)
  g.overlay(relative, content)
}

// overlay puts a text into the Program alone, as an editor does before a save.
func (g *residentGraph) overlay(relative, content string) {
  name := shimtspath.RootedFilePathFromAbsolute(g.path(relative))
  named := rule.ProjectSource{FileName: string(name), PhysicalName: g.path(relative)}
  if g.sources[relative] == nil {
    g.changes.Entered = append(g.changes.Entered, named)
  } else {
    g.changes.Replaced = append(g.changes.Replaced, named)
  }
  g.sources[relative] = shimparser.ParseSourceFile(shimast.SourceFileParseOptions{FileName: name}, content, shimcore.ScriptKindTS)
}

// leave deletes a file and takes it out of the Program.
func (g *residentGraph) leave(relative string) {
  g.drop(relative)
  g.remove(relative)
}

// drop takes a file out of the Program alone.
func (g *residentGraph) drop(relative string) {
  g.changes.Left = append(g.changes.Left, rule.ProjectSource{
    FileName: string(g.sources[relative].FileName()), PhysicalName: g.path(relative),
  })
  delete(g.sources, relative)
}

func (g *residentGraph) check() (*capturedProjectReporter, *rule.ProjectInputTrace) {
  return g.checkWith(g.memory)
}

func (g *residentGraph) checkWith(memory evidenceMemory) (*capturedProjectReporter, *rule.ProjectInputTrace) {
  sources := make([]*shimast.SourceFile, 0, len(g.sources))
  names := map[string]string{}
  for _, relative := range slices.Sorted(maps.Keys(g.sources)) {
    sources = append(sources, g.sources[relative])
    names[string(g.sources[relative].FileName())] = g.path(relative)
  }
  host := g.host
  if host == nil {
    host = g.stored()
  }
  reporter, trace := &capturedProjectReporter{}, rule.NewProjectInputTrace(host)
  context := rule.NewProjectContext(rule.ProjectIdentity{PhysicalProjectRoot: g.root}, sources, nil, rule.SeverityError, g.options, reporter)
  context.Inputs = trace
  context.ResolvedModule = g.resolved
  if !g.unresolved {
    context.PhysicalSource = func(name string) (string, bool) { path, ok := names[name]; return path, ok }
  }
  graphRule{bridge: g.bridge, memory: memory}.Check(context)
  return reporter, trace
}

// cycle returns the findings with the Checks and graph evaluations they took,
// and requires the findings of a Check without any cache.
func (g *residentGraph) cycle(step string) (messages string, checks int, evaluations int64) {
  g.t.Helper()
  entryBefore, _ := g.memory.evaluations.get(g.root)
  standing := false
  if g.reporter != nil {
    next, ok := graphRule{}.ReuseProjectState(g.reporter.state, g.changes)
    if standing = ok && g.trace.Stands(g.stored()); standing {
      g.reporter.state = next
    }
  }
  if !standing {
    checks = 1
    g.reporter, g.trace = g.check()
  }
  g.changes = rule.ProjectSourceChanges{}
  entryAfter, _ := g.memory.evaluations.get(g.root)
  if entryAfter != entryBefore {
    evaluations = 1
  }

  coldMemory := g.memory
  coldMemory.evaluations = nil
  coldMemory.typescript = nil
  coldMemory.diskTypeScript = nil
  coldMemory.markdown = nil
  cold, _ := g.checkWith(coldMemory)
  if !slices.Equal(g.reporter.messages, cold.messages) {
    g.t.Fatalf("%s: the kept findings differ from a new evaluation\nkept: %q\nnew: %q", step, g.reporter.messages, cold.messages)
  }
  return strings.Join(g.reporter.messages, "\n"), checks, evaluations
}

/**
 * Verifies a graph that reads TypeScript references and link targets is
 * evaluated again only when something it consumed moved (#2180).
 *
 * The evaluation cache once refused every such graph, so each watch cycle
 * evaluated it in full.
 *
 * 1. Check claims that cite a Program module, a rooted module outside the
 *    Program and a Markdown section, then repeat without a change.
 * 2. Edit a module nothing selects and a private part of a claimed module.
 * 3. Move each kind of input: the rooted module's text, existence and re-export,
 *    the referenced Program module, the document, and the members of a claim.
 *    Move modules that only the Program holds, which no read can show.
 * 4. Compare the findings of every step with a Check that finds no cache.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check and ReuseProjectState run over files in memory and parsed sources, and every kept result must report what a Check without a cached evaluation reports.
 * @evidence contracts/testing.md#independent-expectations The citations and the files each step changes decide the findings and whether a Check or an evaluation is due.
 * @evidence contracts/testing.md#distinguishing-cases No change, an unselected module, an unselected new module and a private edit separate reuse from a renamed export, a deleted and a restored module, a new candidate beside a re-export, an edited reference, an edited document, and an entered and a left claim file. An unsaved module that only a re-export names must be noticed when it enters, changes and leaves, and so must the first module of a reference that matched none.
 * @evidence contracts/testing.md#execution-ownership TestGraphReusesEvaluationsUntilAnInputMoves is a Go unit entry that calls the rule in process and writes nothing to the disk; its project root keys the shared caches.
 */
func TestGraphReusesEvaluationsUntilAnInputMoves(t *testing.T) {
  g := newResidentGraph(t)
  g.options = json.RawMessage(`{"claims":[
    {"type":"markdown","files":["review.md"],"symbol":"h2","reference":{"type":"typescript","root":"api","files":["index.ts"],"symbol":"property"}},
    {"type":"typescript","files":["src/**/*.ts"],"symbol":"function","reference":[
      {"type":"typescript","files":["lib/**/*.ts"],"symbol":"type"},
      {"type":"markdown","files":["docs/*.md"],"symbol":"h2"}
    ]}
  ]}`)
  expect := func(step, finding string, checks int, evaluations int64) {
    t.Helper()
    messages, gotChecks, gotEvaluations := g.cycle(step)
    if gotChecks != checks || gotEvaluations != evaluations {
      t.Fatalf("%s: %d checks and %d evaluations, want %d and %d\n%s", step, gotChecks, gotEvaluations, checks, evaluations, messages)
    }
    if (finding == "") != (messages == "") || !strings.Contains(messages, finding) {
      t.Fatalf("%s: want a finding with %q, got %s", step, finding, messages)
    }
  }

  run := "/**\n * @evidence ../lib/contract.ts#Contract Runs the contract.\n * @evidence docs/spec.md#start Starts.\n */\nexport function run(): void {}\n"
  g.write("review.md", "## Review\n<!-- @evidence api/index.ts#value Reviews the value. -->\n")
  g.write("api/index.ts", "export { value } from './value';\n")
  g.write("api/value.ts", "export const value = 1;\n")
  g.write("docs/spec.md", "## Start {#start}\n")
  g.source("lib/contract.ts", "export interface Contract {}\n")
  g.source("src/run.ts", run)
  g.source("other/free.ts", "export const free = 1;\n")

  expect("the first check", "", 1, 1)
  g.cycle("a warm evaluation")
  expect("no change", "", 0, 0)
  g.source("other/free.ts", "export const free = 2;\n")
  expect("an unselected module", "", 0, 0)
  g.source("src/run.ts", run+"function helper(): number { return 1; }\n")
  expect("a private edit of a claim", "", 1, 0)

  g.write("api/value.ts", "export const renamed = 1;\n")
  expect("a renamed export of a rooted module", "value", 1, 1)
  g.remove("api/value.ts")
  expect("a deleted rooted module", "value", 1, 1)
  g.write("api/value.ts", "export const value = 1;\n")
  expect("a restored rooted module", "", 1, 1)
  // A directory module answers the same specifier after the file is gone.
  g.write("api/value/index.ts", "export const other = 1;\n")
  expect("a candidate behind the answer", "", 1, 1)
  g.remove("api/value.ts")
  expect("the candidate that became the answer", "value", 1, 1)
  g.write("api/value.ts", "export const value = 1;\n")
  expect("the first candidate restored", "", 1, 1)

  g.source("lib/contract.ts", "export interface Renamed {}\n")
  expect("an edited reference", "Contract", 1, 1)
  g.source("lib/contract.ts", "export interface Contract {}\n")
  expect("the reference restored", "", 1, 1)
  g.write("docs/spec.md", "## Start {#start}\n## Stop {#stop}\n")
  expect("a new section", "docs/spec.md#stop", 1, 1)
  g.write("docs/spec.md", "## Start {#start}\n")
  expect("the section removed", "", 1, 1)

  g.source("src/late.ts", "/** @evidence ../lib/missing.ts#Missing Cites nothing. */\nexport function late(): void {}\n")
  expect("a file that enters a claim", "missing", 1, 1)
  g.leave("src/late.ts")
  expect("a file that leaves a claim", "", 1, 1)

  // The next modules exist in the Program alone, no population selects them,
  // and no recorded read can show that they moved.
  g.source("lib/index.ts", "export type { Extra } from '../extra/extra';\n")
  expect("a re-export of a missing module", "", 1, 1)
  g.overlay("extra/extra.ts", "export interface Extra {}\n")
  expect("the missing module entered the Program", "Missing acknowledgement for 'Extra'", 1, 1)
  g.overlay("extra/extra.ts", "export const extra = 1;\n")
  expect("an edited module that only a re-export reads", "", 1, 1)
  g.overlay("extra/extra.ts", "export interface Extra {}\n")
  expect("that module restored", "Missing acknowledgement for 'Extra'", 1, 1)
  g.drop("extra/extra.ts")
  expect("that module left the Program", "", 1, 1)

  // No module is loaded for a reference that matches none, so only its own
  // population can tell that one entered.
  g.options = json.RawMessage(`{"claims":[{"type":"typescript","files":["other/*.ts"],"symbol":"property","reference":{"type":"typescript","files":["later/**/*.ts"],"symbol":"type"}}]}`)
  g.reporter = nil
  expect("a reference without a module", "matched no typescript files", 1, 1)
  g.overlay("later/first.ts", "export interface Late {}\n")
  expect("the first module of a reference", "Missing acknowledgement for 'Late'", 1, 1)
}
