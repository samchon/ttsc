package strip_test

import (
  "path/filepath"
  "slices"
  "testing"

  shared "github.com/samchon/ttsc/packages/strip/test/internal/shared"
)

// TestJSONAndScriptConfigPathsNeverSpawnTheLauncher verifies the non-TypeScript
// config shapes are untouched by the toolchain resolution.
//
// Only `strip.config.{ts,cts,mts}` spawns ttsx; `.json` is parsed in-process
// and `.js/.cjs/.mjs` run under Node alone. Both variables therefore point at
// paths that cannot be spawned: if the dispatcher ever routed either shape
// through the ttsx branch, or the resolution leaked into the Node branch, the
// load would fail instead of returning the config.
//
//  1. Pin both tool variables at paths that do not exist.
//  2. Load a `.json` and a `.js` config through the dispatcher.
//  3. Assert both return their statement list with no spawn failure.
//  4. Assert the script's inputs hold the module it requires and no name Node
//     does not probe.
//
// @evidence contracts/testing.md#behavioral-verification The strip loader reads JSON and evaluates script config successfully while compiler and ttsx variables name nonexistent files; returned values must match the authored exports. The script's inputs contain the required statements.js and no .tsx candidate.
// @evidence contracts/testing.md#independent-expectations The literal config data is the expectation, and nonexistent pinned TS tools make erroneous routing through ttsx fail. Node's CommonJS resolver tries only the extensions it has registered, and .tsx is none of them.
// @evidence contracts/testing.md#distinguishing-cases JSON loads directly, whereas script uses actual Node import. The case tests TS-tool avoidance, not absence of Node or TypeScript source evaluation.
// @evidence contracts/testing.md#execution-ownership This named entry mixes direct JSON parsing with a real Node script child; no native utility producer or consumer compiler executes.
func TestJSONAndScriptConfigPathsNeverSpawnTheLauncher(t *testing.T) {
  root := shared.StripRealpathIfPossible(t.TempDir())
  t.Setenv("TTSC_TSGO_BINARY", filepath.Join(root, "absent", "tsc"))
  t.Setenv("TTSC_TTSX_BINARY", filepath.Join(root, "absent", "ttsx.js"))

  jsonConfig := filepath.Join(root, "strip.config.json")
  shared.WriteFile(t, jsonConfig, `{"calls":[],"statements":["debugger"]}`)
  raw, err := stripLoadStripConfigFile(jsonConfig, root)
  if err != nil {
    t.Fatalf("json config load failed with an unspawnable launcher pinned: %v", err)
  }
  assertStripsDebuggerOnly(t, "json", raw)

  scriptConfig := filepath.Join(root, "script", "strip.config.js")
  shared.WriteFile(t, scriptConfig, "module.exports = { calls: [], statements: require(\"./statements\") };\n")
  statements := filepath.Join(filepath.Dir(scriptConfig), "statements.js")
  shared.WriteFile(t, statements, "module.exports = [\"debugger\"];\n")
  loaded, err := stripLoadStripConfigFileWithInputs(scriptConfig, root)
  if err != nil {
    t.Fatalf("js config load failed with an unspawnable launcher pinned: %v", err)
  }
  assertStripsDebuggerOnly(t, "js", loaded.value)
  if !slices.Contains(loaded.inputs, statements) {
    t.Errorf("inputs %v miss the required %s", loaded.inputs, statements)
  }
  for _, input := range loaded.inputs {
    if filepath.Ext(input) == ".tsx" {
      t.Errorf("%s is an input, but Node never probes it", input)
    }
  }
}

// assertStripsDebuggerOnly checks a loaded config carries the fixture's own
// statement list, so the assertion fails on a silently defaulted config as well
// as on a load failure.
func assertStripsDebuggerOnly(t *testing.T, label string, raw any) {
  t.Helper()
  object, ok := raw.(map[string]any)
  if !ok {
    t.Fatalf("%s config is not an object: %#v", label, raw)
  }
  statements, ok := object["statements"].([]any)
  if !ok || len(statements) != 1 || statements[0] != "debugger" {
    t.Fatalf("%s config statements mismatch: %#v", label, object["statements"])
  }
  calls, ok := object["calls"].([]any)
  if !ok || len(calls) != 0 {
    t.Fatalf("%s config calls mismatch: %#v", label, object["calls"])
  }
}
