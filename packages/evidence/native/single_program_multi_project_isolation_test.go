package evidence

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies single-Program multi-project evaluation keeps five sibling projects
 * isolated while incrementally reusing inventories and graph evaluations.
 *
 * In single-Program workspace mode, one Program holds source files for several
 * workspace packages (e.g. human, render, ingest, engine, interface) plus
 * unselected files, and `evidence/graph` evaluates each project sequentially
 * with its own `ProjectIdentity` and config in one process. Projects must not
 * collide, unselected files must stay unscanned, and edits to one project's
 * TypeScript or Markdown files must invalidate only that project.
 *
 *  1. Build one shared Program source slice spanning five sibling projects plus
 *     an unselected node_modules file, each with its own Markdown contract.
 *  2. Run graphRule.Check for all five projects and assert clean isolation,
 *     per-project corpora, and warm evaluation cache entries.
 *  3. Edit a non-contract private helper in project one and verify all five
 *     stay clean with unchanged evaluation digests; then break project one's
 *     citation and project two's contract and assert exact scoped diagnostics.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check is invoked sequentially for five sibling projects sharing one []*shimast.SourceFile slice and distinct ProjectIdentity roots; cycle one must pass all five with per-project Corpus.Markdown isolation, a private-helper edit in human must preserve clean results and evaluation-cache digest equality, removing human's @evidence tag must fail only human, and adding a new Markdown heading in render must fail only render.
 * @evidence contracts/testing.md#independent-expectations Single-Program multi-project execution requires strict per-project isolation under ProjectIdentity, zero cross-project finding leakage, and exact invalidation when either a TypeScript citation or a Markdown contract changes.
 * @evidence contracts/testing.md#distinguishing-cases Clean five-project baseline, non-contract private-helper edit (must stay clean and keep identical semantic hash), broken TypeScript citation in human (fails only human), and edited Markdown contract in render (fails only render) isolate every invalidation boundary.
 * @evidence contracts/testing.md#execution-ownership TestSingleProgramMultiProjectIsolation is a Go unit entry in packages/evidence/native using t.TempDir contracts, in-memory shim SourceFiles, and direct graphRule.Check calls without spawning a product host or subprocess.
 */
func TestSingleProgramMultiProjectIsolation(t *testing.T) {
  workspace := linkedPopulationWorkspace(t)
  names := []string{"human", "render", "ingest", "engine", "interface"}

  parseAt := func(absPath string, content string) *shimast.SourceFile {
    return shimparser.ParseSourceFile(
      shimast.SourceFileParseOptions{
        FileName: shimtspath.RootedFilePathFromAbsolute(absPath),
      },
      content,
      shimcore.ScriptKindTS,
    )
  }

  roots := make(map[string]string, len(names))
  sourceIndex := make(map[string]int, len(names))
  sharedSources := make([]*shimast.SourceFile, 0, len(names)+1)

  for _, name := range names {
    pkgRoot := filepath.Join(workspace, "packages", name)
    roots[name] = pkgRoot
    writeMarkdownCaptureFiles(t, pkgRoot, map[string]string{
      "docs/spec.md": "## " + name + " requirement {#" + name + "-req}\nContract for " + name + ".\n",
    })
    tsPath := filepath.Join(pkgRoot, "src", "index.ts")
    tsContent := "/**\n * @evidence docs/spec.md#" + name + "-req Implements " + name + ".\n */\nexport function run(): void {}\n"
    sourceIndex[name] = len(sharedSources)
    sharedSources = append(sharedSources, parseAt(tsPath, tsContent))
  }
  // Unselected file in the same shared Program (e.g. node_modules declaration).
  unselectedPath := filepath.Join(roots["human"], "node_modules", "dep", "index.d.ts")
  sharedSources = append(sharedSources, parseAt(unselectedPath, "// @evidence broken/unreadable\nexport interface IDep {}\n"))

  options := json.RawMessage(`{
    "claims": [{
      "type": "typescript",
      "files": ["src/**/*.ts"],
      "symbol": "function",
      "reference": {
        "type": "markdown",
        "files": ["docs/*.md"],
        "symbol": "h2"
      }
    }]
  }`)

  runProject := func(name string) *capturedProjectReporter {
    root := roots[name]
    reporter := &capturedProjectReporter{}
    ctx := rule.NewProjectContext(
      rule.ProjectIdentity{
        LogicalProjectRoot:  root,
        PhysicalProjectRoot: root,
      },
      sharedSources,
      nil,
      rule.SeverityError,
      options,
      reporter,
    )
    graphRule{}.Check(ctx)
    return reporter
  }

  // Cycle 1: all five projects pass cleanly on one shared Program.
  for _, name := range names {
    reporter := runProject(name)
    if len(reporter.messages) != 0 {
      t.Fatalf("cycle 1 %s reported unexpected diagnostics: %v", name, reporter.messages)
    }
    cycle, ok := reporter.state.(*graphCycleState)
    if !ok || cycle == nil || len(cycle.Corpus.Markdown) != 1 || cycle.Corpus.Markdown["docs/spec.md"] == nil {
      t.Fatalf("cycle 1 %s corpus did not isolate its own markdown contract: %+v", name, reporter.state)
    }
    foundOwnHeading := false
    for _, unit := range cycle.Corpus.Markdown["docs/spec.md"].Units {
      if unit.Target == "docs/spec.md#"+name+"-req" {
        foundOwnHeading = true
      }
    }
    if !foundOwnHeading {
      t.Fatalf("cycle 1 %s corpus loaded wrong project's markdown units: %+v", name, cycle.Corpus.Markdown["docs/spec.md"].Units)
    }
  }

  // Cycle 2: edit a private helper in human without changing exported units or tags.
  humanPath := filepath.Join(roots["human"], "src", "index.ts")
  beforeDigest := func() [32]byte {
    graphEvaluations.mutex.Lock()
    defer graphEvaluations.mutex.Unlock()
    return graphEvaluations.entries[roots["human"]].Value.(*graphEvalCacheEntry).digest
  }()
  sharedSources[sourceIndex["human"]] = parseAt(
    humanPath,
    "/**\n * @evidence docs/spec.md#human-req Implements human.\n */\nexport function run(): void {}\nfunction helper(): number { return 42; }\n",
  )
  for _, name := range names {
    reporter := runProject(name)
    if len(reporter.messages) != 0 {
      t.Fatalf("cycle 2 %s reported unexpected diagnostics after private helper edit: %v", name, reporter.messages)
    }
  }
  afterDigest := func() [32]byte {
    graphEvaluations.mutex.Lock()
    defer graphEvaluations.mutex.Unlock()
    return graphEvaluations.entries[roots["human"]].Value.(*graphEvalCacheEntry).digest
  }()
  if afterDigest != beforeDigest {
    t.Fatal("private helper edit changed human's graph evaluation digest")
  }

  // Cycle 3: remove human's @evidence tag -> ONLY human fails; all four siblings stay clean.
  sharedSources[sourceIndex["human"]] = parseAt(
    humanPath,
    "/** Missing evidence citation. */\nexport function run(): void {}\n",
  )
  for _, name := range names {
    reporter := runProject(name)
    if name == "human" {
      if !strings.Contains(strings.Join(reporter.messages, "\n"), "Missing acknowledgement for 'docs/spec.md#human-req'") {
        t.Fatalf("cycle 3 human did not report missing acknowledgement: %v", reporter.messages)
      }
      continue
    }
    if len(reporter.messages) != 0 {
      t.Fatalf("cycle 3 sibling %s leaked diagnostics from human edit: %v", name, reporter.messages)
    }
  }

  // Restore human and edit render's Markdown contract -> ONLY render fails.
  sharedSources[sourceIndex["human"]] = parseAt(
    humanPath,
    "/**\n * @evidence docs/spec.md#human-req Implements human.\n */\nexport function run(): void {}\n",
  )
  writeMarkdownCaptureFiles(t, roots["render"], map[string]string{
    "docs/spec.md": "## render requirement {#render-req}\nContract.\n\n## new requirement {#render-new}\nAdded.\n",
  })
  for _, name := range names {
    reporter := runProject(name)
    if name == "render" {
      if !strings.Contains(strings.Join(reporter.messages, "\n"), "Missing acknowledgement for 'docs/spec.md#render-new'") {
        t.Fatalf("cycle 4 render did not invalidate on edited contract: %v", reporter.messages)
      }
      continue
    }
    if len(reporter.messages) != 0 {
      t.Fatalf("cycle 4 sibling %s reported unexpected diagnostics after render contract edit: %v", name, reporter.messages)
    }
  }
}
