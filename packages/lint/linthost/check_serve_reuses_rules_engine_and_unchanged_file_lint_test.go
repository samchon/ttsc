package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeReusesRulesEngineAndUnchangedFileLint verifies resident
// check-serve reuses validated rule configuration, compiled Engine dispatch
// tables, and per-file pure-AST lint results across incremental updates while
// re-running type-aware and external-state rules and invalidating on
// configuration or topology changes.
//
//  1. Load a three-file project with pure-AST findings and an unknown inline
//     directive on an unchanged file.
//  2. Edit one file and require one rule load, one engine build, cache hits on
//     both unchanged files, preserved unknown-directive warnings and a bounded
//     cache entry count after pruning; then drop one imported file and require
//     the cache to prune its entry.
//  3. Enable a type-aware rule beside the AST rule, edit a cross-file type, and
//     require the unchanged consumer file's type-aware diagnostic to update
//     while still hitting the AST cache.
//  4. Enable an external-state built-in rule (storybook/no-uninstalled-addons),
//     update package.json on disk without editing the source file, and require
//     the diagnostic to refresh without stale AST caching.
//
// @evidence contracts/testing.md#behavioral-verification Exercises residentCheckState over real compiler updates, asserting rule load counts, engine build counts, file cache hit/miss/size counts, unknown-directive warnings, cross-file type-aware diagnostics, and external-state rule refreshes.
// @evidence contracts/testing.md#independent-expectations Authored var declarations, unknown directive comments, cross-file exported types, package.json manifests and config edits determine exact findings and operation counts without reading cache internals as the oracle.
// @evidence contracts/testing.md#distinguishing-cases Contrasts unchanged pure-AST files, an edited file, a dropped file pruned from the cache, a mixed type-aware plus AST project where an imported type changes, a disk-reading built-in rule whose manifest changes without a source edit, and a lint configuration change.
// @evidence contracts/testing.md#execution-ownership Invokes residentCheckState in process over temporary TypeScript projects with real UpdateProgram generations.
func TestCheckServeReusesRulesEngineAndUnchangedFileLint(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")
  root := seedLintProject(t, "import { value } from \"./dep\";\nimport { other } from \"./other\";\nvar mainVal = value + other;\n")
  mainFile := filepath.Join(root, "src", "main.ts")
  depFile := filepath.Join(root, "src", "dep.ts")
  otherFile := filepath.Join(root, "src", "other.ts")
  writeFile(t, depFile, "export var value = 1;\n")
  writeFile(t, otherFile, "// eslint-disable-next-line nonexistent-rule\nexport var other = 2;\n")
  seedLintRules(t, root, map[string]string{"no-var": "error"})

  opts, err := parseSubcommandFlagsWithIO(
    "check-serve",
    []string{"--cwd", root, "--plugins-json", lintManifest(t)},
    nil,
    nil,
  )
  if err != nil {
    t.Fatal(err)
  }
  state := &residentCheckState{}
  defer state.close()

  first := state.run(opts, false)
  if first.Status != 2 || strings.Count(first.Stderr, "[no-var]") != 3 {
    t.Fatalf("first check: status=%d stderr=%q", first.Status, first.Stderr)
  }
  if !strings.Contains(first.Stderr, `ignoring unknown rule "nonexistent-rule"`) {
    t.Fatalf("first check missing unknown directive warning: %q", first.Stderr)
  }
  if state.rules.loads != 1 || state.engineBuilds != 1 {
    t.Fatalf("first check loads=%d engines=%d, want 1/1", state.rules.loads, state.engineBuilds)
  }
  if state.fileCache.hits.Load() != 0 || state.fileCache.misses.Load() != 3 || state.fileCache.size() != 3 {
    t.Fatalf(
      "first check cache hits=%d misses=%d size=%d, want 0/3/3",
      state.fileCache.hits.Load(),
      state.fileCache.misses.Load(),
      state.fileCache.size(),
    )
  }

  // Edit main.ts only: dep.ts and other.ts must hit the AST lint cache.
  writeFile(t, mainFile, "import { value } from \"./dep\";\nimport { other } from \"./other\";\nconst mainVal = value + other;\n")
  second := state.run(opts, state.apply(serveCheckRequest{Changed: []string{mainFile}}))
  if second.Status != 2 || strings.Count(second.Stderr, "[no-var]") != 2 {
    t.Fatalf("second check: status=%d stderr=%q", second.Status, second.Stderr)
  }
  if !strings.Contains(second.Stderr, `ignoring unknown rule "nonexistent-rule"`) {
    t.Fatalf("second check lost unknown directive warning from cached file: %q", second.Stderr)
  }
  if state.rules.loads != 1 || state.engineBuilds != 1 {
    t.Fatalf("second check must reuse rules and engine: loads=%d engines=%d", state.rules.loads, state.engineBuilds)
  }
  if state.fileCache.hits.Load() != 2 || state.fileCache.misses.Load() != 4 || state.fileCache.size() != 3 {
    t.Fatalf(
      "second check cache hits=%d misses=%d size=%d, want 2/4/3",
      state.fileCache.hits.Load(),
      state.fileCache.misses.Load(),
      state.fileCache.size(),
    )
  }

  // Drop ./other from main.ts: cache pruning must drop other.ts so retained
  // entries stay bounded by the active Program's SourceFiles.
  writeFile(t, mainFile, "import { value } from \"./dep\";\nconst mainVal = value;\n")
  pruned := state.run(opts, state.apply(serveCheckRequest{Changed: []string{mainFile}}))
  if pruned.Status != 2 || strings.Count(pruned.Stderr, "[no-var]") != 1 {
    t.Fatalf("pruned check: status=%d stderr=%q", pruned.Status, pruned.Stderr)
  }
  if strings.Contains(pruned.Stderr, "nonexistent-rule") {
    t.Fatalf("pruned check leaked unknown directive warning from dropped file: %q", pruned.Stderr)
  }
  if state.fileCache.size() != 2 {
    t.Fatalf("pruned check cache size=%d, want 2", state.fileCache.size())
  }

  // Enable a type-aware rule (`typescript/await-thenable`) alongside `no-var`.
  // Editing dep.ts's exported type must update main.ts's type-aware finding
  // even though main.ts itself was not edited and still hits the AST cache.
  writeFile(t, depFile, "export const value: Promise<number> = Promise.resolve(1);\n")
  writeFile(t, otherFile, "export const other = 2;\n")
  writeFile(t, mainFile, "import { value } from \"./dep\";\nimport { other } from \"./other\";\nexport async function run() { return (await value) + other; }\n")
  seedLintRules(t, root, map[string]string{
    "no-var":                    "error",
    "typescript/await-thenable": "error",
  })
  third := state.run(opts, state.apply(serveCheckRequest{Changed: []string{depFile, mainFile}}))
  if third.Status != 0 || third.Stderr != "" {
    t.Fatalf("third check (Promise await): status=%d stderr=%q", third.Status, third.Stderr)
  }
  if state.rules.loads != 2 || state.engineBuilds != 2 {
    t.Fatalf("third check must reload rules and engine after config edit: loads=%d engines=%d", state.rules.loads, state.engineBuilds)
  }
  hitsBefore := state.fileCache.hits.Load()

  // Change dep.ts's exported type from Promise<number> to number without editing main.ts.
  writeFile(t, depFile, "export const value: number = 1;\n")
  fourth := state.run(opts, state.apply(serveCheckRequest{Changed: []string{depFile}}))
  if fourth.Status != 2 || !strings.Contains(fourth.Stderr, "[typescript/await-thenable]") {
    t.Fatalf("fourth check must report typescript/await-thenable on unchanged main.ts: status=%d stderr=%q", fourth.Status, fourth.Stderr)
  }
  if state.rules.loads != 2 || state.engineBuilds != 2 {
    t.Fatalf("fourth check must keep cached rules and engine: loads=%d engines=%d", state.rules.loads, state.engineBuilds)
  }
  if state.fileCache.hits.Load() != hitsBefore+2 {
    t.Fatalf("fourth check must hit AST cache for unchanged main.ts and other.ts: hits=%d want=%d", state.fileCache.hits.Load(), hitsBefore+2)
  }

  // Built-in rules that read external disk state (such as package.json in
  // storybook/no-uninstalled-addons) must stay dynamic so edits to external
  // files refresh findings even when the *ast.SourceFile pointer is unchanged.
  storyRoot := seedLintProject(t, "export default { addons: [\"@storybook/addon-essentials\"] };\n")
  pkgFile := filepath.Join(storyRoot, "package.json")
  writeFile(t, pkgFile, `{"name":"story-app","devDependencies":{"storybook":"8.0.0"}}`+"\n")
  seedLintRules(t, storyRoot, map[string]string{
    "no-var":                          "error",
    "storybook/no-uninstalled-addons": "error",
  })
  storyOpts, err := parseSubcommandFlagsWithIO(
    "check-serve",
    []string{"--cwd", storyRoot, "--plugins-json", lintManifest(t)},
    nil,
    nil,
  )
  if err != nil {
    t.Fatal(err)
  }
  storyState := &residentCheckState{}
  defer storyState.close()

  missingAddon := storyState.run(storyOpts, false)
  if missingAddon.Status != 2 || !strings.Contains(missingAddon.Stderr, "[storybook/no-uninstalled-addons]") {
    t.Fatalf("missing addon check: status=%d stderr=%q", missingAddon.Status, missingAddon.Stderr)
  }
  // Install the addon in package.json without editing src/main.ts.
  writeFile(t, pkgFile, `{"name":"story-app","devDependencies":{"storybook":"8.0.0","@storybook/addon-essentials":"8.0.0"}}`+"\n")
  installedAddon := storyState.run(
    storyOpts,
    storyState.apply(serveCheckRequest{Changed: []string{pkgFile}, External: []string{pkgFile}}),
  )
  if installedAddon.Status != 0 || installedAddon.Stderr != "" {
    t.Fatalf("external-state rule must refresh after package.json edit: status=%d stderr=%q", installedAddon.Status, installedAddon.Stderr)
  }
}
