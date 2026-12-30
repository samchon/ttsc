package linthost

import (
  "encoding/json"
  "slices"
  "strings"
  "testing"
)

// TestNoFloatingPromisesFindsACalledValueByBothNames verifies each kind of
// specifier finds a called value by the name the call writes and by the one of
// its declaration, and then judges its place.
//
// The names used to be compared for a specifier of a file alone, so a listed
// member that holds a function was reported under every other kind.
//
//  1. Declare the same values in a file, a package and a `declare module` block.
//  2. Call them as a member, with a string key and behind an import of another
//     name, each beside a value that no specifier lists.
//  3. Run the rule with one kind of specifier, and compare the reported calls.
//  4. Do the same with values of the library.
//
// @evidence contracts/testing.md#behavioral-verification The production cycle runs the rule over a loaded Program with each specifier, and the text of its findings is compared.
// @evidence contracts/testing.md#independent-expectations The answers are those of version 0.41.2, except for `near`, which upstream finds by the package of its type, and for the name of a `declare module` block.
// @evidence contracts/testing.md#distinguishing-cases Each found call stands beside one of another name, and each place that matches beside one that does not.
// @evidence contracts/testing.md#execution-ownership Every row checks a project that exists in memory, in the lint Go process.
func TestNoFloatingPromisesFindsACalledValueByBothNames(t *testing.T) {
  const declarations = `export const api: { run: () => Promise<void>; walk: () => Promise<void> };
export const load: () => Promise<void>;
export const save: () => Promise<void>;
export const send: () => Promise<void>;
export const sweep: typeof Promise.resolve;
`
  const every = "api.run(); api['run'](); api.walk(); quick(); slow(); last(); sweep(); near();"
  const unlisted = "api.walk(); last(); near();"
  const names = `"name":["run","load","slow","sweep"]`
  from := func(module string) string {
    return `import { api, load as quick, save as slow, send as last, sweep } from "` + module + `";
declare const near: typeof quick;
` + every
  }
  const library = `import quick = WebAssembly.compile;
import slow = WebAssembly.instantiate;
import last = WebAssembly.instantiate;
declare const bytes: ArrayBuffer;
declare const step: IteratorYieldResult<() => Promise<void>>;
declare const mine: { value: () => Promise<void> };
step.value(); step['value'](); quick(bytes); slow(bytes); last(bytes); mine.value();`

  for _, row := range []struct {
    source, specifiers, want string
  }{
    {from("./local"), `"run","load","slow","sweep"`, unlisted},
    {from("pkg"), `"run","/^load$/","slow","sweep"`, unlisted},

    {from("./local"), `{"from":"file",` + names + `,"path":"src/local.d.ts"}`, unlisted},
    {from("./local"), `{"from":"file",` + names + `,"path":"src/main.ts"}`, every},

    {from("pkg"), `{"from":"package",` + names + `,"package":"pkg"}`, unlisted},
    {from("pkg"), `{"from":"package",` + names + `,"package":"ambient"}`, every},
    {from("ambient"), `{"from":"package",` + names + `,"package":"ambient"}`, unlisted},
    {from("./local"), `{"from":"package",` + names + `,"package":"pkg"}`, every},
    // The package of the type counts as well.
    {from("pkg"), `{"from":"package","name":"near","package":"pkg"}`, strings.TrimSuffix(every, " near();")},

    {library, `{"from":"lib","name":["value","compile","slow"]}`, "last(bytes); mine.value();"},
    {from("./local"), `{"from":"lib",` + names + `}`, every},
  } {
    engine, err := newRuleSnapshotEngine("typescript/no-floating-promises", json.RawMessage(`{"allowForKnownSafeCalls":[`+row.specifiers+`]}`))
    if err != nil {
      t.Errorf("%s: %v", row.specifiers, err)
      continue
    }
    program, diagnostics, err := loadMemoryProgram(t, memoryProjectRoot(t), map[string]string{
      "tsconfig.json":                 `{"compilerOptions":{"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","strict":true,"types":[]},"files":["src/main.ts","src/ambient.d.ts"]}`,
      "package.json":                  `{"name":"project"}`,
      "src/main.ts":                   row.source,
      "src/local.d.ts":                declarations,
      "src/ambient.d.ts":              "declare module \"ambient\" {\n" + declarations + "}\n",
      "node_modules/pkg/package.json": `{"name":"pkg","types":"index.d.ts"}`,
      "node_modules/pkg/index.d.ts":   declarations,
    }, loadProgramOptions{forceNoEmit: true})
    if err != nil || len(diagnostics) != 0 || program == nil {
      t.Fatalf("load: diagnostics %v, error %v", diagnostics, err)
    }
    findings := program.runLintCycle(engine)
    slices.SortFunc(findings, func(a, b *Finding) int { return a.Pos - b.Pos })
    var got []string
    for _, finding := range findings {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if reported := strings.Join(got, " "); reported != row.want {
      t.Errorf("%s reports %q, want %q in\n%s", row.specifiers, reported, row.want, row.source)
    }
    program.close()
  }
}
