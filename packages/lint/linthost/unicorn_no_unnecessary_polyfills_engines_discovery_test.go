package linthost

import (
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
  redundant := func(name string, cycle *cycleMemo) bool {
    ctx := &Context{
      File:             parseTSFile(t, filepath.ToSlash(filepath.Join(root, name)), ""),
      CurrentDirectory: root,
      cycleMemo:        cycle,
    }
    set, ok := unicornNoUnnecessaryPolyfillsUnavailableSet(ctx, unicornNoUnnecessaryPolyfillsOptions{})
    if !ok {
      t.Fatalf("%s: no targets", name)
    }
    return !unicornNoUnnecessaryPolyfillsHas(set, "es.array.from-async")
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
}
