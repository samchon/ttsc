//go:build !js || !wasm

package linthost

import (
  "path/filepath"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestWorkspaceSiblingResultStandsForWhatItRead verifies that a package's whole
// result is taken over only while the files, their physical paths, the engine,
// the import targets and the run it came from still answer for it.
//
//  1. Finish a run of one package.
//  2. Ask for its result with one part changed, in the run or in the question.
//  3. Require the result to stand only for the changes no rule could see.
//
// @evidence contracts/testing.md#behavioral-verification The state that keeps the result decides whether it stands for the next request.
// @evidence contracts/testing.md#independent-expectations Each row states whether a rule of the package could answer differently.
// @evidence contracts/testing.md#distinguishing-cases A moved import target counts only for a rule that reads targets, and an affected file only for a rule that reads types and only within the package. A moved link counts only on the path of a file or of the directory the config's patterns are relative to.
// @evidence contracts/testing.md#execution-ownership Parsed files and engine flags in process, without a Program.
func TestWorkspaceSiblingResultStandsForWhatItRead(t *testing.T) {
  parse := func(name string) *shimast.SourceFile {
    return parseTSFile(t, "/api/src/"+name, "export {};\n")
  }
  first, second, edited, elsewhere := parse("first.ts"), parse("second.ts"), parse("first.ts"), parse("other.ts")
  files := []*shimast.SourceFile{first, second}
  affects := func(file *shimast.SourceFile) affectedFileSet {
    return affectedFileSet{files: map[*shimast.SourceFile]struct{}{file: {}}}
  }
  failure := []*Finding{{Rule: "test/fails", engineFailure: true}}
  moved := func(directory string) *pathLinks {
    return &pathLinks{Directories: map[string]string{filepath.FromSlash(directory): filepath.FromSlash("/moved")}}
  }
  patterned := &Engine{config: &ConfigStore{entries: []ConfigEntry{{BaseDir: "/api", Files: []string{"src/**"}}}}}

  for _, row := range []struct {
    name      string
    engine    *Engine
    unwatched bool
    findings  []*Finding
    asked     *Engine
    files     []*shimast.SourceFile
    affected  affectedFileSet
    targets   uint64
    links     *pathLinks
    stands    bool
  }{
    {name: "nothing moved", engine: &Engine{}, targets: 1, stands: true},
    {name: "an ordinary finding", engine: &Engine{}, findings: []*Finding{{Rule: "no-var"}}, targets: 1, stands: true},
    {name: "a target moved, unread", engine: &Engine{}, targets: 2, stands: true},
    {name: "a target moved, read", engine: &Engine{hasObservedRules: true}, targets: 2},
    {name: "no target moved, read", engine: &Engine{hasObservedRules: true}, targets: 1, stands: true},
    {name: "a file edited", engine: &Engine{}, files: []*shimast.SourceFile{edited, second}, targets: 1},
    {name: "a file entered", engine: &Engine{}, files: []*shimast.SourceFile{first, second, elsewhere}, targets: 1},
    {name: "a file left", engine: &Engine{}, files: []*shimast.SourceFile{first}, targets: 1},
    {name: "a type moved, unread", engine: &Engine{}, affected: affects(second), targets: 1, stands: true},
    {name: "a type moved, read", engine: &Engine{hasTypeScopedRules: true}, affected: affects(second), targets: 1},
    {name: "a type moved elsewhere", engine: &Engine{hasTypeScopedRules: true}, affected: affects(elsewhere), targets: 1, stands: true},
    {name: "another engine", engine: &Engine{}, asked: &Engine{}, targets: 1},
    {name: "a directory of its files moved", engine: &Engine{}, targets: 1, links: moved("/api/src")},
    {name: "a directory moved elsewhere", engine: &Engine{}, targets: 1, links: moved("/web/src"), stands: true},
    {name: "the directory of its patterns moved", engine: patterned, targets: 1, links: moved(absoluteMatchBase("/api"))},
    {name: "another pattern directory moved", engine: patterned, targets: 1, links: moved(absoluteMatchBase("/web")), stands: true},
    {name: "a rule without a cache scope", engine: &Engine{hasUncacheableRules: true}, targets: 1},
    {name: "a read nothing watches", engine: &Engine{hasObservedRules: true}, unwatched: true, targets: 1},
    {name: "a rule that failed", engine: &Engine{}, findings: failure, targets: 1},
  } {
    t.Run(row.name, func(t *testing.T) {
      state := &siblingLintState{}
      lint := siblingLint{
        files: files,
        state: state,
        run:   &packageRun{engine: row.engine, findings: row.findings, unwatched: row.unwatched},
      }
      lint.finish(1)
      if !slices.Equal(lint.findings, row.findings) {
        t.Fatalf("the run's own findings are lost: %v", lint.findings)
      }
      asked, current := row.asked, row.files
      if asked == nil {
        asked = row.engine
      }
      if current == nil {
        current = files
      }
      if got := state.canReuseWholeSibling(asked, current, row.affected, row.targets, row.links, nil); got != row.stands {
        t.Fatalf("the result stands = %t, want %t", got, row.stands)
      }
    })
  }
}

// TestPackagesThatReadProjectStateFollowEachOther verifies that no other
// package's project rule runs between a package's project rules and the file
// rules that read what they published.
//
//  1. Let one project rule keep the package it checked last in itself, as a
//     contributor may, and publish the same package.
//  2. Run two packages whose file rule compares both, in one call.
//  3. Require both file rules to meet their own package.
//
// @evidence contracts/testing.md#behavioral-verification runPackages runs project and file rules of two packages through the real engine.
// @evidence contracts/testing.md#independent-expectations The published state names the package, so the rule's own memory must name the same one.
// @evidence contracts/testing.md#distinguishing-cases Two packages are needed: running both project rules first leaves the first package with the memory of the second.
// @evidence contracts/testing.md#execution-ownership Doubles in a registry of the test over parsed files.
func TestPackagesThatReadProjectStateFollowEachOther(t *testing.T) {
  const projectName, fileName = "project-test/remembers", "project-test/compares"
  last := ""
  remembers := projectRuleTestDouble{name: projectName, check: func(ctx *publicrule.ProjectContext) {
    last = ctx.Identity.PhysicalProjectRoot
    ctx.SetState(last)
  }}
  met := map[string]string{}
  compares := projectResultFileRuleTestDouble{name: fileName, check: func(ctx *publicrule.Context) {
    published, _ := ctx.ProjectResult(projectName).State.(string)
    met[published] = last
  }}
  registry := contributedRegistry(t, []publicrule.Rule{compares}, remembers)

  var runs []*packageRun
  for _, root := range []string{"/app", "/api"} {
    files := []*shimast.SourceFile{parseTSFile(t, root+"/src/index.ts", "export {};\n")}
    runs = append(runs, &packageRun{
      engine:           registry.newEngine(RuleConfig{projectName: SeverityError, fileName: SeverityError}, false),
      files:            files,
      currentDirectory: root,
      affected:         allFilesAffected(),
      evaluation: &projectEvaluation{
        identity: publicrule.ProjectIdentity{PhysicalProjectRoot: root},
        files:    files,
      },
    })
  }
  (&program{}).runPackages(runs)
  if len(met) != 2 || met["/app"] != "/app" || met["/api"] != "/api" {
    t.Fatalf("file rules met another package's project rule: %v", met)
  }
}
