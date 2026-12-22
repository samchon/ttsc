//go:build !js || !wasm

package linthost

import (
  "fmt"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// claimedSourcesRule reports how many sources its population holds, the text of
// one external file beside it and the target of the alias in alias.ts.
type claimedSourcesRule struct{ checks *int }

func (claimedSourcesRule) Name() string                 { return "reuse-probe/claimed" }
func (claimedSourcesRule) NeedsTypeChecker() bool       { return false }
func (claimedSourcesRule) UsesProjectInputReader() bool { return true }

func (claimedSourcesRule) claims(source publicrule.ProjectSource) bool {
  return strings.Contains(filepath.ToSlash(source.PhysicalName), "/claimed/")
}

func (r claimedSourcesRule) Check(ctx *publicrule.ProjectContext) {
  *r.checks++
  claimed, marks, alias := 0, 0, ""
  for _, source := range ctx.Sources {
    name := string(source.FileName())
    if target, ok := ctx.ResolvedModule(name, "@side"); ok {
      alias = " and the alias of " + filepath.Base(target)
    }
    physical, ok := ctx.PhysicalSource(name)
    if !ok {
      ctx.Report("no physical path for " + name)
    }
    if r.claims(publicrule.ProjectSource{FileName: name, PhysicalName: physical}) {
      claimed++
      marks += strings.Count(source.Text(), "mark")
    }
  }
  if physical, ok := ctx.PhysicalSource("/no/source.ts"); ok {
    ctx.Report("a name outside the sources has the physical path " + physical)
  }
  document, err := ctx.Inputs.ReadFile(filepath.Join(ctx.Identity.PhysicalProjectRoot, "claim.txt"))
  if err != nil {
    document = []byte("missing")
  }
  ctx.SetState(claimed)
  ctx.Report(fmt.Sprintf("%s claims %d sources with %d marks for %s%s", filepath.Base(ctx.Identity.PhysicalProjectRoot), claimed, marks, document, alias))
}

func (r claimedSourcesRule) ReuseProjectState(state any, changes publicrule.ProjectSourceChanges) (any, bool) {
  for _, sources := range [][]publicrule.ProjectSource{changes.Replaced, changes.Entered, changes.Left} {
    for _, source := range sources {
      if r.claims(source) {
        return nil, false
      }
    }
  }
  return state, true
}

// TestResidentProjectRulesKeepTheirResults verifies a resident host runs a
// project rule again only if something the rule consumed moved (#2180).
//
// Every cycle once ran every project rule over all sources, resolved the rules
// of every file for that, and linted an untouched workspace package again.
//
//  1. Check a project and a workspace package that both enable one rule.
//  2. Repeat without a change and edit a source outside the population.
//  3. Move each input: a source, the population's members, the external file, an
//     ignore entry, the options and a compiler option. Require a fresh
//     lifecycle without a Program reload for the external edit.
//  4. Let a file rule report into the project rule in a later cycle, and repeat
//     the steps that matter through the linked route.
//
// @evidence contracts/testing.md#behavioral-verification Real cycles of both resident routes print the findings a cold check of the same files prints.
// @evidence contracts/testing.md#independent-expectations The rule counts its own runs; the files each step touches decide how many are due.
// @evidence contracts/testing.md#distinguishing-cases No change, an unclaimed edit and an unclaimed new file separate reuse from a claimed edit, an entered and a left member, changed, deleted and restored external text, an ignore entry, another target of a paths alias and lost events, for a consumer and a sibling package.
// @evidence contracts/testing.md#execution-ownership In-process requests over a temporary workspace with rule registrations that end with the test.
func TestResidentProjectRulesKeepTheirResults(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  checks := 0
  rule := claimedSourcesRule{checks: &checks}
  adapter, err := inspectProjectContributor(rule)
  if err != nil {
    t.Fatal(err)
  }
  registeredProjectRules[rule.Name()] = adapter
  invalidateRuntimeRuleCodes()
  t.Cleanup(func() {
    delete(registeredProjectRules, rule.Name())
    invalidateRuntimeRuleCodes()
  })

  root := realProjectPath(t.TempDir())
  app, api := filepath.Join(root, "app"), filepath.Join(root, "packages", "api")
  main, claimed := filepath.Join(app, "src", "main.ts"), filepath.Join(app, "src", "claimed", "one.ts")
  imported := filepath.Join(api, "src", "index.ts")
  writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, 'packages/*']\n")
  writeFile(t, filepath.Join(app, "package.json"), `{"name":"app","devDependencies":{"@ttsc/lint":"*"}}`)
  alias := func(target string) {
    writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","paths":{"@side":["./src/`+target+`"]}},"include":["src"]}`)
  }
  alias("left.ts")
  writeFile(t, filepath.Join(app, "src", "alias.ts"), "export { side } from \"@side\";\n")
  writeFile(t, filepath.Join(app, "src", "left.ts"), "export const side = 1;\n")
  writeFile(t, filepath.Join(app, "src", "right.ts"), "export const side = 1;\n")
  writeFile(t, filepath.Join(api, "package.json"), `{"name":"api","devDependencies":{"@ttsc/lint":"*"}}`)
  writeFile(t, filepath.Join(api, "tsconfig.json"), `{"include":["src"]}`)
  writeFile(t, main, "export { api } from \"../../packages/api/src/index\";\n")
  writeFile(t, claimed, "export const one = 1; // mark\n")
  writeFile(t, imported, "export const api = 1;\n")
  for _, directory := range []string{app, api} {
    writeFile(t, filepath.Join(directory, "claim.txt"), "v1")
  }
  configure := func(directory, ignores string) {
    writeFile(t, filepath.Join(directory, "lint.config.json"), fmt.Sprintf(`{"ignores":[%q],"rules":{"reuse-probe/claimed":"error","no-var":"error"}}`, ignores))
  }
  configure(app, "generated/**")
  configure(api, "generated/**")

  args := []string{"--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects"}
  base, err := parseSubcommandFlagsWithIO("check-serve", args, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  state := workspaceCheckState()
  defer state.close()

  // cycle requires want runs of the rule and the answer of a cold check, which
  // runs it twice itself.
  cycle := func(step string, req serveCheckRequest, want int) string {
    t.Helper()
    before := checks
    reply := state.run(base, state.apply(req))
    ran := checks - before
    cold := workspaceCheckState()
    defer cold.close()
    if answer := cold.run(base, false); reply.Stderr != answer.Stderr || reply.Status != answer.Status {
      t.Fatalf("%s: the resident answer differs from a cold check\nresident: %s\ncold: %s", step, reply.Stderr, answer.Stderr)
    }
    if ran != want {
      t.Fatalf("%s ran the rule %d times, want %d\n%s", step, ran, want, reply.Stderr)
    }
    return reply.Stderr
  }
  // edit reports paths by name, as a watcher that lost nothing does.
  edit := func(paths ...string) serveCheckRequest {
    return serveCheckRequest{Changed: paths, Complete: true}
  }
  external := func(path string) serveCheckRequest {
    return serveCheckRequest{Changed: []string{path}, External: []string{path}, Complete: true}
  }

  first := cycle("the first check", serveCheckRequest{}, 2)
  if strings.Contains(first, "physical path") {
    t.Fatalf("the rule got a wrong population: %s", first)
  }
  for _, want := range []string{"app claims 1 sources with 1 marks for v1", "api claims 0 sources with 0 marks for v1"} {
    if !strings.Contains(first, want) {
      t.Fatalf("the first check lacks %q: %s", want, first)
    }
  }
  sibling := state.siblings[filepath.Join(api, "tsconfig.json")]
  if sibling == nil {
    t.Fatalf("the package is no sibling: %v", state.siblings)
  }
  matched := func() int {
    return state.engine.projectSelection.matched + sibling.engine.projectSelection.matched
  }
  names := matched()

  cycle("no change", serveCheckRequest{}, 0)
  if state.projectResults.replays != 1 || sibling.projectResults.replays != 1 {
    t.Fatalf("an uncertified request repeated the reads %d and %d times, want once each", state.projectResults.replays, sibling.projectResults.replays)
  }
  cycle("no change that the watcher certifies", serveCheckRequest{Complete: true}, 0)
  hits := sibling.wholeHits.Load()
  writeFile(t, main, "export { api } from \"../../packages/api/src/index\";\nexport const body = 1;\n")
  cycle("an unclaimed edit", edit(main), 0)
  if state.projectResults.replays != 1 || sibling.projectResults.replays != 1 {
    t.Fatal("a certified source edit repeated the reads")
  }
  if sibling.wholeHits.Load() != hits+1 {
    t.Fatal("an edit elsewhere linted the workspace package again")
  }
  if matched() != names {
    t.Fatalf("edits matched %d more file names against the ignore entries", matched()-names)
  }

  writeFile(t, claimed, "export const one = 1; // mark mark\n")
  if stderr := cycle("a claimed edit", edit(claimed), 1); !strings.Contains(stderr, "1 sources with 2 marks") {
    t.Fatalf("a claimed edit reports the old source: %s", stderr)
  }
  writeFile(t, imported, "export const api = 2;\n")
  cycle("an unclaimed edit of the package", edit(imported), 0)

  unclaimed, second := filepath.Join(app, "src", "other.ts"), filepath.Join(app, "src", "claimed", "two.ts")
  writeFile(t, unclaimed, "export {};\n")
  cycle("an unclaimed new file", serveCheckRequest{Invalidate: true}, 0)
  if matched() != names+1 {
    t.Fatalf("one new file matched %d file names against the ignore entries", matched()-names)
  }
  writeFile(t, second, "export {};\n")
  cycle("a new member", serveCheckRequest{Invalidate: true}, 1)
  if err := os.Remove(second); err != nil {
    t.Fatal(err)
  }
  cycle("a member that left", serveCheckRequest{Invalidate: true}, 1)

  document := filepath.Join(app, "claim.txt")
  previousProgram := state.program
  previousLifecycle := state.program.identity.LifecycleID
  writeFile(t, document, "v2")
  if stderr := cycle("an external edit", external(document), 1); !strings.Contains(stderr, "app claims 1 sources with 2 marks for v2") || !strings.Contains(stderr, "for v1") {
    t.Fatalf("an external edit reports the old text: %s", stderr)
  }
  if state.program != previousProgram || state.program.identity.LifecycleID == previousLifecycle {
    t.Fatal("an external edit must start a new rule lifecycle on the resident Program")
  }
  writeFile(t, document, "v2")
  cycle("an external write of the same text", external(document), 0)
  // Nothing names this change, as after lost events.
  writeFile(t, filepath.Join(api, "claim.txt"), "v3")
  replays := sibling.projectResults.replays
  cycle("an unreported external edit", serveCheckRequest{}, 1)
  if repeated := sibling.projectResults.replays - replays; repeated != 1 {
    t.Fatalf("a package whose result fell repeated the reads %d times, want once", repeated)
  }
  if err := os.Remove(document); err != nil {
    t.Fatal(err)
  }
  cycle("a deleted external file", external(document), 1)
  cycle("no change after the deletion", serveCheckRequest{}, 0)

  configure(app, "src/claimed/**")
  if stderr := cycle("an ignore entry", external(filepath.Join(app, "lint.config.json")), 1); !strings.Contains(stderr, "app claims 0 sources") {
    t.Fatalf("an ignored source still counts: %s", stderr)
  }
  configure(app, "generated/**")
  if stderr := cycle("the ignore entry removed", external(filepath.Join(app, "lint.config.json")), 1); !strings.Contains(stderr, "the alias of left.ts") {
    t.Fatalf("the rule lost the target of an alias: %s", stderr)
  }
  // No source moves with a compiler option, so nothing else can tell the rules.
  alias("right.ts")
  if stderr := cycle("another target of an alias", serveCheckRequest{Invalidate: true}, 2); !strings.Contains(stderr, "the alias of right.ts") {
    t.Fatalf("a kept result holds the old target of an alias: %s", stderr)
  }
  cycle("no change after another target", serveCheckRequest{}, 0)

  // The linked route publishes the reads of a result it keeps.
  linked := LoadedProgramCheckState{discovery: suppliedPackages()}
  var changed []string
  complete := true
  borrowed := func(step string, want int) {
    t.Helper()
    before := checks
    report, err := linked.CheckLoadedProgram(state.program.tsProgram, state.program.parsed, nil, osvfs.FS(), args, LoadedProgramHistory{
      Changes: func() ([]string, bool) { return changed, complete },
    })
    if err != nil || len(report.Diagnostics) != 2 {
      t.Fatalf("%s: %d findings, %v", step, len(report.Diagnostics), err)
    }
    if checks-before != want {
      t.Fatalf("%s ran the rule %d times, want %d", step, checks-before, want)
    }
    if _, ok := report.Observations.HostInputHashes[filepath.Join(api, "claim.txt")]; !ok || !report.Observations.Complete {
      t.Fatalf("%s: the input proof lacks the rule's read: complete=%t %v", step, report.Observations.Complete, report.Observations.HostInputHashes)
    }
  }
  borrowed("the first linked check", 2)
  directories := linked.physicalPaths.work.directories
  changed = []string{main}
  borrowed("a linked edit", 0)
  if linked.physicalPaths.work.directories != directories || linked.physicalPaths.work.components != 0 {
    t.Fatal("a certified linked edit resolved directories again")
  }
  writeFile(t, document, "v4")
  changed = []string{document}
  borrowed("a linked external edit", 1)
  changed, complete = nil, false
  borrowed("a linked check after lost events", 0)

  // A file rule's report reaches the kept result of every cycle, and no other.
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{
    name: "reuse-probe/reporter",
    check: func(ctx *publicrule.Context) {
      if strings.Contains(ctx.File.Text(), "complain") {
        ctx.ProjectResult(rule.Name()).Report("a file complains")
      }
    },
  })
  invalidateRuntimeRuleCodes()
  writeFile(t, filepath.Join(app, "lint.config.json"), `{"rules":{"reuse-probe/claimed":"error","reuse-probe/reporter":"error"}}`)
  cycle("a file rule beside the project rule", external(filepath.Join(app, "lint.config.json")), 1)
  writeFile(t, main, "export { api } from \"../../packages/api/src/index\"; // complain\n")
  if stderr := cycle("a file that reports", edit(main), 0); strings.Count(stderr, "a file complains") != 1 {
    t.Fatalf("a kept result lost the file rule's report: %s", stderr)
  }
  if stderr := cycle("the report repeated", serveCheckRequest{}, 0); strings.Count(stderr, "a file complains") != 1 {
    t.Fatalf("a kept result holds a wrong number of reports: %s", stderr)
  }
  writeFile(t, main, "export { api } from \"../../packages/api/src/index\";\n")
  if stderr := cycle("a file that stopped reporting", edit(main), 0); strings.Contains(stderr, "a file complains") {
    t.Fatalf("a kept result holds an old report: %s", stderr)
  }
}
