package evidence

import (
  "encoding/json"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

/**
 * Verifies a citation through a name that only the compiler options explain
 * reaches the module the Program resolved it to.
 *
 * An import through a tsconfig `paths` alias type-checked while its citation
 * ended in "Unresolved module". The target is no read and no source, so a kept
 * evaluation must ask for it again.
 *
 * 1. Cite a function through an alias, before and after the Program maps it.
 * 2. Repeat the Check, move the alias to another module and take it away.
 * 3. Resolve one specifier per kind, with and without a declared root.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over temporary sources with a supplied ResolvedModule, and typeScriptLoader.resolve answers a table of specifiers.
 * @evidence contracts/testing.md#independent-expectations The supplied map states where each name leads, and the files there decide what a citation finds.
 * @evidence contracts/testing.md#distinguishing-cases A mapped name, a slash name, a package import and a relative name resolve; an installed package keeps its own address although the options map its name; a stylesheet, a missing target and an unmapped name do not. A declared root admits a target inside it and refuses one outside. An equal answer keeps the evaluation, and another or no answer does not.
 * @evidence contracts/testing.md#execution-ownership TestACitationFollowsTheProgramsOwnResolution is a Go unit entry in the native test process over t.TempDir; the host's answer is supplied.
 */
func TestACitationFollowsTheProgramsOwnResolution(t *testing.T) {
  g := &residentGraph{t: t, root: linkedPopulationWorkspace(t), sources: map[string]*shimast.SourceFile{}}
  g.options = json.RawMessage(`{"claims":[{"type":"typescript","files":["src/*.ts"],"symbol":"function","reference":{"type":"typescript","files":["lib/*.ts"],"symbol":"function"}}]}`)
  g.source("src/run.ts", "import type { get } from '@/get';\n/** @evidence {@link get} Runs it. */\nexport function run(): void {}\n")
  g.source("lib/left.ts", "export function get(): void {}\n")
  g.source("lib/right.ts", "export interface Right {}\n")

  // Another compiler option withdraws the kept result, so every step checks.
  expect := func(step, finding string, evaluations int64) {
    t.Helper()
    g.reporter = nil
    messages, _, got := g.cycle(step)
    if (finding == "") != (messages == "") || !strings.Contains(messages, finding) {
      t.Fatalf("%s: want a finding with %q, got %s", step, finding, messages)
    }
    if got != evaluations {
      t.Fatalf("%s: %d evaluations, want %d", step, got, evaluations)
    }
  }
  expect("no alias", "Unresolved module '@/get'", 1)
  g.modules = map[string]string{"@/get": "lib/left.ts"}
  expect("an alias", "", 1)
  expect("the same alias", "", 0)
  g.modules["@/get"] = "lib/right.ts"
  expect("another target", "'lib/right.ts' declares no selected unit named 'get'", 1)
  g.modules = nil
  expect("the alias removed", "Unresolved module '@/get'", 1)

  g.write("node_modules/sdk/package.json", `{"types":"./index.d.ts"}`)
  g.write("node_modules/sdk/index.d.ts", "export declare function get(): void;\n")
  g.write("lib/style.css", "")
  g.modules = map[string]string{
    "@/get": "lib/left.ts", "/@/get": "lib/left.ts", "#get": "lib/left.ts", "./rooted": "lib/left.ts",
    "@/run": "src/run.ts", "sdk": "lib/right.ts", "@/style": "lib/style.css", "@/gone": "lib/gone.ts",
  }
  sources := []*shimast.SourceFile{g.sources["src/run.ts"], g.sources["lib/left.ts"], g.sources["lib/right.ts"]}
  loader := newTypeScriptLoaderWithSources(g.root, nil, sources)
  loader.target = g.resolved
  globs, err := newGlobSet([]string{"*.ts"})
  if err != nil {
    t.Fatal(err)
  }
  base := resolvePopulationBase(g.root, "lib")
  confined := loader.rootedEntries(base, base.Absolute, globs).loader
  const outside, foreign = "the re-export leaves the explicitly configured root", "a package re-export is outside the explicitly configured root"
  for _, c := range []struct{ specifier, free, rooted, refusal string }{
    {"@/get", "lib/left.ts", "lib/left.ts", ""},
    {"/@/get", "lib/left.ts", "lib/left.ts", ""},
    {"#get", "lib/left.ts", "lib/left.ts", ""},
    {"./rooted", "lib/left.ts", "lib/left.ts", ""},
    {"@/run", "src/run.ts", "", outside},
    {"sdk", "node_modules/sdk/index.d.ts", "lib/right.ts", ""},
    {"@/style", "", "", foreign},
    {"@/gone", "", "", foreign},
    {"unmapped", "", "", foreign},
  } {
    if got := loader.resolve("lib/right.ts", c.specifier); got != c.free {
      t.Errorf("'%s' resolves to '%s', want '%s'", c.specifier, got, c.free)
    }
    if got := confined.resolve("lib/right.ts", c.specifier); got != c.rooted || confined.failure("lib/right.ts -> "+c.specifier) != c.refusal {
      t.Errorf("'%s' below a root resolves to '%s' with %q, want '%s' with %q", c.specifier, got, confined.failure("lib/right.ts -> "+c.specifier), c.rooted, c.refusal)
    }
  }
  if got := loader.resolve("src/unknown.ts", "@/get"); got != "" {
    t.Errorf("a file outside the Program has no resolution, got '%s'", got)
  }
}
