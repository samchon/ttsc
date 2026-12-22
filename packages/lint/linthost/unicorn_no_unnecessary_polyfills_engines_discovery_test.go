package linthost

import (
  "encoding/json"
  "path/filepath"
  "testing"
)

// TestUnicornNoUnnecessaryPolyfillsEnginesDiscovery verifies the final
// fallback: with neither option nor Browserslist config, the rule uses the
// fixture-root `package.json` engines for the authored inputs.
//
// The two authored fixtures contrast the array-from-async expectations:
// still needed on the node 18 range, redundant on node 22. The manifest is
// read as Node reads it, so one saved with a UTF-8 byte order mark declares
// the same engines (samchon/ttsc#1945).
//
//  1. `engines.node ">=18"` -> `array-from-async` still needed -> silent.
//  2. `engines.node "22"` -> redundant -> report.
//  3. `engines.node "22"` behind a byte order mark -> redundant -> report.
//  4. Change the engines within one cycle: the files of the directory keep the
//     first answer, and the next cycle reads the new one.
//  5. Ask within one cycle for two directories, two option scopes and two
//     working directories. Each keeps its own answer.
//  6. Rewrite the usage statistics a query reads. The next cycle follows them.
//
// @evidence contracts/testing.md#behavioral-verification The rule resolves the fixture-root package engines when neither explicit targets nor Browserslist configuration exists, exercising the real fallback through array-from-async.
// @evidence contracts/testing.md#independent-expectations Authored expected outcomes use the feature boundary where Node >=18 includes runtimes needing Array.fromAsync whereas Node 22 already provides it.
// @evidence contracts/testing.md#distinguishing-cases The same import is clean under engines.node >=18 and reports under 22, with or without a leading U+FEFF; an undecoded marked manifest declares no engines, and the default targets still need the polyfill, so the rule would stay silent. A second file asks after the manifest changed, once in the same cycle and once in the next, which tells one lookup per directory and cycle from one per import and from one per process.
// @evidence contracts/testing.md#execution-ownership TestUnicornNoUnnecessaryPolyfillsEnginesDiscovery owns its literal cases as a discoverable Go unit entry; the owning operation runs in the shared Go test process with isolated fixture state and no consumer installation, native producer or product child host.
func TestUnicornNoUnnecessaryPolyfillsEnginesDiscovery(t *testing.T) {
  assertProjectClean(t, map[string]string{
    "package.json": `{"engines":{"node":">=18"}}`,
  }, "index.ts", `import x from "array-from-async"`, "")

  assertProjectReports(t, map[string]string{
    "package.json": `{"engines":{"node":"22"}}`,
  }, "index.ts", `import x from "array-from-async"`, "", polyfillMessageBuiltIn)

  assertProjectReports(t, map[string]string{
    "package.json": "\uFEFF" + `{"engines":{"node":"22"}}`,
  }, "index.ts", `import x from "array-from-async"`, "", polyfillMessageBuiltIn)

  root := t.TempDir()
  asks := func(name, cwd, targets, feature string, cycle *cycleMemo) bool {
    t.Helper()
    ctx := &Context{
      File:             parseTSFile(t, filepath.ToSlash(filepath.Join(root, name)), ""),
      CurrentDirectory: cwd,
      cycleMemo:        cycle,
    }
    set, ok := unicornNoUnnecessaryPolyfillsUnavailableSet(ctx, unicornNoUnnecessaryPolyfillsOptions{Targets: json.RawMessage(targets)})
    if !ok {
      t.Fatalf("%s: no targets", name)
    }
    return !unicornNoUnnecessaryPolyfillsHas(set, feature)
  }
  redundant := func(name string, cycle *cycleMemo) bool {
    t.Helper()
    return asks(name, root, "", "es.array.from-async", cycle)
  }
  manifest := filepath.Join(root, "package.json")
  writeFile(t, manifest, `{"engines":{"node":"22"}}`)
  cycle := &cycleMemo{}
  first := redundant("first.ts", cycle)
  writeFile(t, manifest, `{"engines":{"node":">=18"}}`)
  if second := redundant("second.ts", cycle); !first || !second {
    t.Errorf("redundant = %t then %t within one cycle, want one answer from node 22", first, second)
  }
  if redundant("second.ts", &cycleMemo{}) {
    t.Error("the next cycle kept the engines of the previous one")
  }

  // The manifest at the root still needs the polyfill.
  writeFile(t, filepath.Join(root, "modern", "package.json"), `{"engines":{"node":"22"}}`)
  fresh := &cycleMemo{}
  if redundant("old.ts", fresh) || !redundant("modern/new.ts", fresh) {
    t.Error("two directories shared one answer within a cycle")
  }
  if !asks("old.ts", root, `{"node":"22"}`, "es.array.from-async", fresh) {
    t.Error("the options of one scope answered for another")
  }

  const query = `{"browsers":"> 0% in my stats"}`
  shares := func(cwd, version string) {
    writeFile(t, filepath.Join(root, cwd, "browserslist-stats.json"), `{"chrome":{"`+version+`":1}}`)
  }
  shares("a", "80")
  shares("b", "120")
  sorted := func(cwd string, cycle *cycleMemo) bool {
    t.Helper()
    return asks("old.ts", filepath.Join(root, cwd), query, "es.array.to-sorted", cycle)
  }
  if sorted("a", fresh) || !sorted("b", fresh) {
    t.Error("the statistics of one working directory answered for another")
  }
  shares("a", "120")
  if !sorted("a", &cycleMemo{}) {
    t.Error("the next cycle kept the statistics of the previous one")
  }
}
