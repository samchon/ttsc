package driver_test

import (
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestTransformGraphReportsEveryInput Verifies the graph of a Program names
// each file its transforms can depend on, each file that could take the place of
// one, and nothing else.
//
// A bundler erases type-only imports from its own graph, and a cached output is
// reused as long as the reported inputs are unchanged. An input left out here is
// therefore a stale output there, and a needless one is a needless rebuild.
//
//  1. Load one project with type-only and triple-slash references, global
//     declarations, an extended config, and imports whose winner is a script, a
//     script behind a directory link, and a package beside a folder named like a
//     script.
//  2. Require the direct edges without one from a file to itself, an empty entry
//     for a file without any, the files of the global scope and the config chain.
//  3. Require the candidates before each winner and none after it.
//  4. Require the hash and the real path of what was read, null for what was
//     missing, and a negative file answer for the folder.
//  5. Require the compiler's case policy in the encoded graph.
//
// @evidence contracts/testing.md#behavioral-verification NewTransformGraph runs over a loaded Program, and its edges, globals, configs, candidates, observations and proofs are read, then its encoding.
// @evidence contracts/testing.md#independent-expectations The authored references and config chain are the edges; SHA-256 and the filesystem give the proofs; TypeScript's extension order decides which sibling could win.
// @evidence contracts/testing.md#distinguishing-cases A type-only and a path reference, an ambient, a global augmentation and its indirect type, and two modules outside the global scope; `.ts` before and `.jsx` after a `.js` winner, plain and behind a link; a missing file beside a folder of a script's name.
// @evidence contracts/testing.md#execution-ownership This Go unit loads one Program over a temporary project in process. On Windows it creates the link itself as a junction.
func TestTransformGraphReportsEveryInput(t *testing.T) {
  root := t.TempDir()
  const mytype = "export interface MyType { id: string }\n"
  const winner = "export function winner() {}\n"
  for name, text := range map[string]string{
    "tsconfig.base.json": `{"compilerOptions":{"strict":true}}`,
    "tsconfig.json": `{
  "extends": "./tsconfig.base.json",
  "compilerOptions": { "lib":["es5"],"skipDefaultLibCheck":true,"types":[], "allowJs": true, "module": "nodenext", "moduleResolution": "nodenext", "noImplicitAny": false, "target": "es2022" },
  "files": ["index.ts", "mytype.ts", "ambient.d.ts", "ref.d.ts", "umd.d.ts", "augment.d.ts", "src/main.ts", "src/linked.ts", "src/package.ts"]
}`,
    "package.json": `{"private":true,"type":"commonjs"}`,
    "index.ts":     "/// <reference path=\"./ref.d.ts\" />\nimport type { MyType } from \"./mytype\";\nimport type * as own from \"./index\";\nexport const value: MyType = { id: \"x\" };\nexport type Own = typeof own;\n",
    "mytype.ts":    mytype,
    "ambient.d.ts": "declare const GLOBAL_FLAG: number;\n",
    "ref.d.ts":     "declare interface Referenced { flag: boolean }\n",
    "umd.d.ts":     "export as namespace Toolkit; export const version: string;\n",
    "augment.d.ts": "import type { Value } from './bridge'; import type { Value as Direct } from './value'; declare global { const shared: Value; const direct: Direct; }\n",
    "bridge.ts":    "export type { Value } from './value';\n",
    "value.d.ts":   "export type Value = number;\n",

    "src/main.ts":    "import { winner } from './value';\nexport function main(): void { winner(); }\n",
    "src/value.js":   winner,
    "src/linked.ts":  "import { winner } from '../link/value';\nexport function linked(): void { winner(); }\n",
    "real/value.js":  winner,
    "src/package.ts": "import punycode from 'punycode';\nexport const version = punycode.version;\n",

    "node_modules/punycode/package.json":    `{"name":"punycode","version":"0.0.0","main":"punycode.js"}`,
    "node_modules/punycode/punycode.js":     "module.exports = { version: '0.0.0' };\n",
    "node_modules/punycode.js/package.json": `{"name":"punycode.js","version":"0.0.0","main":"punycode.js"}`,
    "node_modules/punycode.js/punycode.js":  "module.exports = { version: 'other' };\n",
  } {
    writeProjectFile(t, root, name, text)
  }
  link, target := filepath.Join(root, "link"), filepath.Join(root, "real")
  if runtime.GOOS == "windows" {
    if err := windowsjunction.Create(link, target); err != nil {
      t.Fatal(err)
    }
  } else if err := os.Symlink(target, link); err != nil {
    t.Fatal(err)
  }
  program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceNoEmit: true})
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", err, diagnostics)
  }
  defer program.Close()
  graph := driver.NewTransformGraph(program, root)
  if graph == nil {
    t.Fatal("a loaded Program has no graph")
  }

  if edges := slices.Sorted(slices.Values(graph.Edges["index.ts"])); !slices.Equal(edges, []string{"mytype.ts", "ref.d.ts"}) {
    t.Errorf("index.ts depends on %v", edges)
  }
  if edges, ok := graph.Edges["mytype.ts"]; !ok || len(edges) != 0 {
    t.Errorf("mytype.ts depends on %v, present %v", edges, ok)
  }
  for _, global := range []string{"ambient.d.ts", "ref.d.ts", "umd.d.ts", "augment.d.ts", "bridge.ts", "value.d.ts"} {
    if !slices.Contains(graph.Globals, global) {
      t.Errorf("the global scope lacks %s: %v", global, graph.Globals)
    }
  }
  for _, module := range []string{"index.ts", "mytype.ts"} {
    if slices.Contains(graph.Globals, module) {
      t.Errorf("the global scope holds the module %s", module)
    }
  }
  if !slices.Contains(graph.ResolutionInputs, "value.ts") {
    t.Errorf("a new value.ts can replace the global type's value.d.ts: %v", graph.ResolutionInputs)
  }
  // Two files of the global scope import value.d.ts, so its candidates come twice.
  if unique := slices.Compact(slices.Sorted(slices.Values(graph.ResolutionInputs))); !slices.Equal(graph.ResolutionInputs, unique) {
    t.Errorf("the resolution inputs are not sorted and unique: %v", graph.ResolutionInputs)
  }
  var configs []string
  for _, config := range graph.Configs {
    if filepath.IsAbs(filepath.FromSlash(config)) {
      if relative, err := filepath.Rel(root, filepath.FromSlash(config)); err == nil {
        config = filepath.ToSlash(relative)
      }
    }
    configs = append(configs, config)
  }
  if !slices.Equal(configs, []string{"tsconfig.json", "tsconfig.base.json"}) {
    t.Errorf("the configs are %v", graph.Configs)
  }
  assertNoBundledEntries(t, graph)

  for _, row := range []struct{ source, before, winner, after string }{
    {"src/main.ts", "src/value.ts", "", "src/value.jsx"},
    {"src/linked.ts", "link/value.ts", "link/value.js", "link/value.jsx"},
    {"src/package.ts", "node_modules/punycode.js", "", ""},
  } {
    candidates := graph.Candidates[row.source]
    if !slices.Contains(candidates, row.before) || row.winner != "" && !slices.Contains(candidates, row.winner) || slices.Contains(candidates, row.after) {
      t.Errorf("%s has the candidates %v", row.source, candidates)
    }
  }
  for name, text := range map[string]string{"mytype.ts": mytype, "src/value.js": winner} {
    digest := sha256.Sum256([]byte(text))
    if hash := graph.InputHashes[name]; hash == nil || *hash != hex.EncodeToString(digest[:]) {
      t.Errorf("%s has the hash %v", name, hash)
    }
    physical, err := filepath.EvalSymlinks(filepath.Join(root, filepath.FromSlash(name)))
    if err != nil {
      t.Fatal(err)
    }
    if realpath := graph.InputRealpaths[name]; realpath == nil || *realpath != filepath.Clean(physical) {
      t.Errorf("%s has the real path %v, want %s", name, realpath, physical)
    }
  }
  for _, name := range []string{"src/value.ts", "node_modules/punycode.js"} {
    hash, hashed := graph.InputHashes[name]
    realpath, resolved := graph.InputRealpaths[name]
    if !hashed || hash != nil || !resolved || realpath != nil {
      t.Errorf("%s was no file, but has %v (%v) and %v (%v)", name, hash, hashed, realpath, resolved)
    }
  }
  if folder := graph.InputObservations["node_modules/punycode.js"]; folder.FileExists == nil || *folder.FileExists {
    t.Errorf("a folder was observed as %+v", folder)
  }
  if len(graph.InputProofFailures) != 0 {
    t.Errorf("unchanged inputs failed: %v", graph.InputProofFailures)
  }

  encoded, err := json.Marshal(graph)
  if err != nil {
    t.Fatal(err)
  }
  var fields struct {
    CaseSensitive *bool `json:"useCaseSensitiveFileNames"`
  }
  if err := json.Unmarshal(encoded, &fields); err != nil {
    t.Fatal(err)
  }
  if fields.CaseSensitive == nil || *fields.CaseSensitive != program.TSProgram.UseCaseSensitiveFileNames() || runtime.GOOS == "windows" && *fields.CaseSensitive {
    t.Errorf("the encoded case policy is %v", fields.CaseSensitive)
  }
}

// assertNoBundledEntries requires that no edge and no global names the embedded
// standard library, which is no file.
func assertNoBundledEntries(t *testing.T, graph *driver.TransformGraph) {
  t.Helper()
  for source, targets := range graph.Edges {
    for _, name := range append([]string{source}, targets...) {
      if strings.HasPrefix(name, "bundled:") {
        t.Errorf("%s depends on %s", source, name)
      }
    }
  }
  for _, global := range graph.Globals {
    if strings.HasPrefix(global, "bundled:") {
      t.Errorf("the global scope holds %s", global)
    }
  }
}
