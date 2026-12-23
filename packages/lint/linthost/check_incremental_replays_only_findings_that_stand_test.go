package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"
  "time"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// incrementalWithholdingRule is a project rule that can refuse the proof of its
// reads, which keeps a check from saving its lint state.
type incrementalWithholdingRule struct{ withhold *bool }

func (incrementalWithholdingRule) Name() string                 { return "test/incremental-withholding" }
func (incrementalWithholdingRule) NeedsTypeChecker() bool       { return false }
func (incrementalWithholdingRule) UsesProjectInputReader() bool { return true }
func (r incrementalWithholdingRule) Check(ctx *publicrule.ProjectContext) {
  if *r.withhold {
    ctx.Inputs.Unavailable()
  }
}

// incrementalConfigProof is a rule config with an authored proof of its files.
type incrementalConfigProof struct {
  RuleConfig
  state residentRuleConfigState
}

func (p incrementalConfigProof) residentRuleConfigState() residentRuleConfigState { return p.state }

// TestCheckIncrementalReplaysOnlyFindingsThatStand verifies a later one-shot
// check reports the findings of files it does not lint, and none that moved.
//
// The state of an earlier check once outlived what it was true for. A rule that
// failed left the findings it was to replace, and a check that saved no lint
// state left the state of the check before beside newer build information.
//
//  1. Check files with a syntax finding, a typed one, an unknown directive, an
//     uninstalled addon and an import no file answers.
//  2. Repeat unchanged and with another output directory, and require the same
//     report without linting the settled files. The unchanged check leaves the
//     files of the state as they are.
//  3. Move only what the observed rules read: a manifest, and an import target
//     the Program never holds.
//  4. Change an exported type while a typed rule panics on its reader, then
//     check again without the panic. A directive of the reader, whose text did
//     not move, keeps suppressing.
//  5. Change it back in a check that withholds its state, then check again.
//  6. Move the type in a check that cannot replace the build information, whose
//     place a directory takes meanwhile, and move it back over the old one.
//  7. Move the type beside a syntax error of another file, repair the error,
//     move the type back beside the error, and undo both. The compiler compares
//     nothing in a check with the error.
//  8. Change nothing but an option of a rule.
//  9. Require that a config without a complete proof of its files gets no key
//     under which a check could save its findings.
//
// @evidence contracts/testing.md#behavioral-verification RunCheckWithIO runs separate invocations that share only the incremental directory, and their printed reports are compared.
// @evidence contracts/testing.md#independent-expectations The sources, the manifest and the disk of each step decide which rules have something to report.
// @evidence contracts/testing.md#distinguishing-cases Findings that stand separate from findings whose import target, manifest or type moved, a failed rule from a passing one, and a check that saved its state from one that did not.
// @evidence contracts/testing.md#execution-ownership Temporary project and incremental directories with buffered IO, in process; rule registrations end with the test.
func TestCheckIncrementalReplaysOnlyFindingsThatStand(t *testing.T) {
  panics, withhold, blocked := false, false, false
  root, incremental := realProjectPath(t.TempDir()), t.TempDir()
  buildInfo := filepath.Join(incremental, "check.tsbuildinfo")
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{
    name:             "test/incremental-flaky",
    scope:            publicrule.FileCacheTypes,
    needsTypeChecker: true,
    check: func(ctx *publicrule.Context) {
      if !strings.HasSuffix(string(ctx.File.FileName()), "/user.ts") {
        return
      }
      if blocked {
        // The check has read its build information and has not written it yet.
        if err := os.RemoveAll(buildInfo); err != nil {
          t.Error(err)
        }
        if err := os.MkdirAll(filepath.Join(buildInfo, "held"), 0o755); err != nil {
          t.Error(err)
        }
      }
      if panics {
        panic("flaky")
      }
    },
  })
  adapter, err := inspectProjectContributor(incrementalWithholdingRule{withhold: &withhold})
  if err != nil {
    t.Fatal(err)
  }
  registeredProjectRules[adapter.name] = adapter
  invalidateRuntimeRuleCodes()
  t.Cleanup(func() {
    delete(registeredProjectRules, adapter.name)
    invalidateRuntimeRuleCodes()
  })

  write := func(name, text string) { writeFile(t, filepath.Join(root, filepath.FromSlash(name)), text) }
  install := func(addons string) {
    write("package.json", `{"name":"app","devDependencies":{"storybook":"8.0.0"`+addons+`}}`)
  }
  exported := func(result string) { write("src/api.ts", "export declare function load(): "+result+";\n") }
  write("tsconfig.json", `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES5"],"strict":true,"noEmit":true,"target":"es2022","module":"esnext","types":[]},"include":["src/*.ts"]}`)
  configure := func(emptyCatch string) {
    write("lint.config.json", `{"rules":{
    "no-var": "warn",
    "no-empty": ["error", {"allowEmptyCatch": `+emptyCatch+`}],
    "typescript/no-floating-promises": "error",
    "storybook/no-uninstalled-addons": "error",
    "test/incremental-flaky": "error",
    "test/incremental-withholding": "error",
    "boundaries/element-types": ["error", {"rules": [{"from": "app", "disallow": "private"}], "elements": [
      {"type": "app", "pattern": "src/*.ts"},
      {"type": "private", "pattern": "src/private/**"}
    ]}]
  }}`)
  }
  configure("true")
  install("")
  exported("number")
  write("src/user.ts", "import { load } from \"./api\";\nload();\n// eslint-disable-next-line typescript/no-floating-promises\nload();\n")
  write("src/settled.ts", "// eslint-disable-next-line no-such-rule\nvar settled = 1;\ndeclare const done: Promise<number>;\ndone;\ntry { settled; } catch {}\nexport { settled };\n")
  story := func(rest string) {
    write("src/story.ts", "export default { addons: [\"@storybook/addon-essentials\"] };\n"+rest)
  }
  story("")
  write("src/edge.ts", "// @ts-ignore\nimport \"./private/script\";\nexport {};\n")
  if err := os.MkdirAll(filepath.Join(root, "src", "private"), 0o755); err != nil {
    t.Fatal(err)
  }
  script := filepath.Join(root, "src", "private", "script.js")

  check := func(step, outDir string) (string, int) {
    t.Helper()
    observations := filepath.Join(t.TempDir(), "observations.json")
    var stdout, stderr bytes.Buffer
    RunCheckWithIO([]string{
      "--cwd=" + root,
      "--tsconfig=tsconfig.json",
      "--outDir=" + filepath.Join(root, outDir),
      "--plugins-json=" + lintManifestWithConfig(t, map[string]any{"configFile": "./lint.config.json"}),
      "--check-observations-json=" + observations,
      "--check-incremental-dir=" + incremental,
    }, &stdout, &stderr)
    raw, err := os.ReadFile(observations)
    if err != nil {
      t.Fatalf("%s: %v\n%s", step, err, stderr.String())
    }
    var observed struct {
      LintedFiles int `json:"lintedFiles"`
    }
    if err := json.Unmarshal(raw, &observed); err != nil {
      t.Fatalf("%s: %v", step, err)
    }
    return stderr.String(), observed.LintedFiles
  }
  first, all := check("first", "one")
  if all != 5 {
    t.Fatalf("the first check linted %d files, want 5\n%s", all, first)
  }
  // idle counts the files whose rules read what nothing confirms between two
  // invocations, so that they run in each.
  long := time.Unix(1e9, 0)
  for _, name := range []string{"check.tsbuildinfo", "lint-state.json"} {
    if err := os.Chtimes(filepath.Join(incremental, name), long, long); err != nil {
      t.Fatal(err)
    }
  }
  rewritten := func() (names []string) {
    for _, name := range []string{"check.tsbuildinfo", "lint-state.json"} {
      if info, err := os.Stat(filepath.Join(incremental, name)); err != nil || !info.ModTime().Equal(long) {
        names = append(names, name)
      }
    }
    return names
  }
  second, idle := check("unchanged", "one")
  if second != first || idle >= all-1 {
    t.Fatalf("an unchanged check linted %d files and reports\n%s\nwant\n%s", idle, second, first)
  }
  if names := rewritten(); len(names) != 0 {
    t.Fatalf("an unchanged check wrote %v again", names)
  }

  var held []byte
  type report struct{ syntax, typed, addon, edge, failed, empty int }
  for _, step := range []struct {
    name   string
    move   func()
    outDir string
    want   report
    // linted is the number of files beyond idle, or -1 where the edit decides
    // whether the compiler rechecks the file too.
    linted int
  }{
    {"another output directory", func() {}, "two", report{syntax: 1, typed: 1, addon: 1}, 0},
    {"an installed addon", func() { install(`,"@storybook/addon-essentials":"8.0.0"`) }, "one", report{syntax: 1, typed: 1}, 0},
    {"a created target", func() { writeFile(t, script, "export {};\n") }, "one", report{syntax: 1, typed: 1, edge: 1}, -1},
    {"a deleted target", func() {
      if err := os.Remove(script); err != nil {
        t.Fatal(err)
      }
    }, "one", report{syntax: 1, typed: 1}, -1},
    {"a failed rule", func() { exported("Promise<number>"); panics = true }, "one", report{syntax: 1, typed: 2, failed: 1}, 2},
    {"the check after the failure", func() { panics = false }, "one", report{syntax: 1, typed: 2}, 1},
    {"a withheld state", func() { exported("number"); withhold = true }, "one", report{syntax: 1, typed: 1}, 2},
    {"the check after it", func() { withhold = false }, "one", report{syntax: 1, typed: 1}, -1},
    {"build information that cannot be replaced", func() {
      exported("Promise<number>")
      blocked = true
      var err error
      if held, err = os.ReadFile(buildInfo); err != nil {
        t.Fatal(err)
      }
    }, "one", report{syntax: 1, typed: 2}, -1},
    {"the type moved back over the old one", func() {
      exported("number")
      blocked = false
      if err := os.RemoveAll(buildInfo); err != nil {
        t.Fatal(err)
      }
      writeFile(t, buildInfo, string(held))
    }, "one", report{syntax: 1, typed: 1}, -1},
    {"a type that moved beside a syntax error", func() { exported("Promise<number>"); story("export const broken = ;\n") }, "one", report{syntax: 1, typed: 2}, -1},
    {"the repaired error", func() { story("") }, "one", report{syntax: 1, typed: 2}, -1},
    {"the type moved back beside the error", func() { exported("number"); story("export const broken = ;\n") }, "one", report{syntax: 1, typed: 1}, -1},
    {"the state before both", func() { exported("Promise<number>"); story("") }, "one", report{syntax: 1, typed: 2}, -1},
    {"an unchanged check", func() {}, "one", report{syntax: 1, typed: 2}, 0},
    {"another option", func() { configure("false") }, "one", report{syntax: 1, typed: 2, empty: 1}, -1},
  } {
    step.move()
    stderr, linted := check(step.name, step.outDir)
    got := report{
      syntax: strings.Count(stderr, "[no-var]"),
      typed:  strings.Count(stderr, "[typescript/no-floating-promises]"),
      addon:  strings.Count(stderr, "[storybook/no-uninstalled-addons]"),
      edge:   strings.Count(stderr, "[boundaries/element-types]"),
      failed: strings.Count(stderr, "panicked while checking this node: flaky"),
      empty:  strings.Count(stderr, "[no-empty]"),
    }
    if got != step.want || strings.Count(stderr, `ignoring unknown rule "no-such-rule"`) != 1 {
      t.Fatalf("%s: reported %+v, want %+v and one unknown rule\n%s", step.name, got, step.want, stderr)
    }
    if step.linted >= 0 && linted != idle+step.linted {
      t.Fatalf("%s: linted %d files, want %d beside the %d of every check", step.name, linted, step.linted, idle)
    }
  }

  if names := rewritten(); len(names) != 2 {
    t.Fatalf("the edits replaced only %v", names)
  }

  engine := NewEngine(RuleConfig{"no-var": SeverityError})
  for _, proof := range []struct {
    name   string
    state  residentRuleConfigState
    stable bool
  }{
    {"a complete proof", residentRuleConfigState{
      dependencies: []configDependencyFingerprint{{Path: "lint.config.ts", IdentityStable: true}},
      files:        map[string]bool{"lint.config.ts": true},
    }, true},
    {"a file without a digest", residentRuleConfigState{files: map[string]bool{"lint.config.ts": false}}, false},
    {"a dependency that moved", residentRuleConfigState{dependencies: []configDependencyFingerprint{{Path: "lint.config.ts"}}}, false},
  } {
    rules := incrementalConfigProof{RuleConfig{"no-var": SeverityError}, proof.state}
    if key, stable := lintIncrementalConfigHash(&subcommandOpts{}, &program{}, rules, engine); stable != proof.stable || stable != (key != "") {
      t.Errorf("%s: stable=%t with key %q, want %t", proof.name, stable, key, proof.stable)
    }
  }
}
