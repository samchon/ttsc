package linthost

import (
  "encoding/json"
  "errors"
  "path/filepath"
  "strings"
  "sync/atomic"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

type cacheableContributorTestRule struct {
  name  string
  calls *atomic.Int64
}

func (r cacheableContributorTestRule) Name() string { return r.name }

func (r cacheableContributorTestRule) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

func (r cacheableContributorTestRule) NeedsTypeChecker() bool { return false }

func (r cacheableContributorTestRule) FileCacheScope() publicrule.FileCacheScope {
  return publicrule.FileCacheAST
}

func (r cacheableContributorTestRule) ValidateOptions(raw json.RawMessage) error {
  if len(raw) == 0 {
    return nil
  }
  var opts struct {
    Marker string `json:"marker"`
  }
  if err := json.Unmarshal(raw, &opts); err != nil {
    return err
  }
  if opts.Marker == "invalid" {
    return errors.New("marker must not be invalid")
  }
  return nil
}

func (r cacheableContributorTestRule) Check(ctx *publicrule.Context, node *shimast.Node) {
  r.calls.Add(1)
  if ctx == nil || ctx.File == nil || node == nil {
    return
  }
  if strings.Contains(ctx.File.Text(), "FORBIDDEN_MARKER") {
    ctx.Report(node, "found forbidden marker")
  }
}

// TestCheckServeIncrementalTypeAwareLint verifies resident check-serve reuses
// cached type-aware findings on unaffected files, refreshes transitively
// affected importers, invalidates all files on global-scope or
// module-augmentation edits, and honors CacheableFileRule and OptionsValidator
// for contributor file rules.
//
//  1. Load a project with main -> middle -> leaf, an unrelated module, a
//     type-aware rule, and a FileCacheAST contributor rule with OptionsValidator.
//  2. Edit leaf's exported type and verify main updates while unrelated hits
//     both AST and type caches and the pure contributor does not re-walk
//     unchanged files.
//  3. Edit a module-augmentation file targeting unrelated and verify unrelated
//     re-runs type-aware rules instead of serving stale findings.
//  4. Pass invalid contributor options and verify eager rejection before walk.
//
// @evidence contracts/testing.md#behavioral-verification Exercises residentCheckState across real UpdateProgram edits, verifying type-aware finding updates, fileCache.typeHits reuse counts, contributor invocation counts, module-augmentation invalidation, and eager Engine.ConfigError rejection.
// @evidence contracts/testing.md#independent-expectations Authored Promise-to-number type changes, transitive re-exports, module augmentation, forbidden-marker text, and invalid option payloads fix every expected diagnostic and invocation count independently of cache internals.
// @evidence contracts/testing.md#distinguishing-cases Contrasts an edited leaf, a transitively importing consumer, an unrelated module hitting both AST and type caches, a module augmentation invalidating unrelated modules, and an invalid contributor option rejected before file dispatch.
// @evidence contracts/testing.md#execution-ownership Registers a temporary contributor adapter in process, drives residentCheckState against a temporary TypeScript project, and restores the rule registry on cleanup.
func TestCheckServeIncrementalTypeAwareLint(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")

  const ruleName = "test/cacheable-ast-contributor"
  if LookupRule(ruleName) != nil {
    t.Fatalf("test rule %q already registered", ruleName)
  }
  var contributorCalls atomic.Int64
  meta, err := inspectContributor(cacheableContributorTestRule{name: ruleName, calls: &contributorCalls})
  if err != nil {
    t.Fatal(err)
  }
  adapter := newContributorAdapter(meta)
  registered.rules[ruleName] = adapter
  invalidateRuntimeRuleCodes()
  t.Cleanup(func() {
    delete(registered.rules, ruleName)
    invalidateRuntimeRuleCodes()
  })

  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{
    "compilerOptions": {"skipDefaultLibCheck": true, "target":"ES2022","module":"ESNext","moduleResolution":"Bundler","strict":true,"noEmit":true},
    "files": ["src/main.ts", "src/unrelated.ts", "src/augment.ts"]
  }`)
  leafFile := filepath.Join(root, "src", "leaf.ts")
  middleFile := filepath.Join(root, "src", "middle.ts")
  mainFile := filepath.Join(root, "src", "main.ts")
  unrelatedFile := filepath.Join(root, "src", "unrelated.ts")
  augmentFile := filepath.Join(root, "src", "augment.ts")

  writeFile(t, leafFile, "export const leafValue: Promise<number> = Promise.resolve(1);\n")
  writeFile(t, middleFile, "export { leafValue } from \"./leaf\";\n")
  writeFile(t, mainFile, "import { leafValue } from \"./middle\";\nexport async function runMain() { return await leafValue; }\n")
  writeFile(t, unrelatedFile, "export interface Box { value: Promise<number>; }\nexport async function runUnrelated(b: Box) { return await b.value; }\n")
  writeFile(t, augmentFile, "export const keepAugmentModule = true;\n")
  writeFile(t, filepath.Join(root, "lint.config.json"), `{
    "rules": {
      "typescript/await-thenable": "error",
      "`+ruleName+`": ["error", {"marker": "ok"}]
    }
  }`)

  opts, err := parseSubcommandFlagsWithIO("check-serve", []string{
    "--cwd", root, "--plugins-json", lintManifest(t),
  }, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  state := &residentCheckState{}
  defer state.close()

  first := state.run(opts, false)
  if first.Status != 0 || first.Stderr != "" {
    t.Fatalf("first check: status=%d stderr=%q", first.Status, first.Stderr)
  }
  if got := contributorCalls.Load(); got != 5 {
    t.Fatalf("first check contributor calls=%d, want 5", got)
  }

  // Edit leaf.ts only: main.ts (via middle.ts) must re-run type-aware rules and
  // report await-thenable, while unrelated.ts and augment.ts hit the type cache,
  // and the FileCacheAST contributor runs ONLY on the 1 edited file (leaf.ts).
  writeFile(t, leafFile, "export const leafValue: number = 1;\n")
  typeHitsBefore := state.fileCache.typeHits.Load()
  contributorBefore := contributorCalls.Load()
  second := state.run(opts, state.apply(serveCheckRequest{Changed: []string{leafFile}}))
  if second.Status != 2 || !strings.Contains(second.Stderr, "[typescript/await-thenable]") || !strings.Contains(second.Stderr, "main.ts") {
    t.Fatalf("second check must report await-thenable on main.ts: status=%d\n%s", second.Status, second.Stderr)
  }
  if got := state.fileCache.typeHits.Load() - typeHitsBefore; got != 2 {
    t.Fatalf("expected 2 type-cache hits (unrelated.ts and augment.ts), got %d", got)
  }
  if got := contributorCalls.Load() - contributorBefore; got != 1 {
    t.Fatalf("expected FileCacheAST contributor to run only on edited leaf.ts (1 call), got %d", got)
  }

  // Edit augment.ts to add a module augmentation on ./unrelated: must invalidate
  // program-wide type findings so unrelated.ts re-runs type-aware rules.
  writeFile(t, augmentFile, "import \"./unrelated\";\ndeclare module \"./unrelated\" { interface Box { extra: number; } }\nexport const keepAugmentModule = true;\n")
  typeHitsBefore = state.fileCache.typeHits.Load()
  third := state.run(opts, state.apply(serveCheckRequest{Changed: []string{augmentFile}}))
  if third.Status != 2 || !strings.Contains(third.Stderr, "[typescript/await-thenable]") {
    t.Fatalf("third check after module augmentation: status=%d\n%s", third.Status, third.Stderr)
  }
  if got := state.fileCache.typeHits.Load() - typeHitsBefore; got != 0 {
    t.Fatalf("module augmentation must invalidate cached type findings for all files, got %d hits", got)
  }

  // Invalid contributor option must be rejected eagerly via OptionsValidator.
  writeFile(t, filepath.Join(root, "lint.config.json"), `{
    "rules": {
      "`+ruleName+`": ["error", {"marker": "invalid"}]
    }
  }`)
  contributorBefore = contributorCalls.Load()
  invalid := state.run(opts, state.apply(serveCheckRequest{}))
  if invalid.Status != 2 || !strings.Contains(invalid.Stderr, "marker must not be invalid") {
    t.Fatalf("invalid contributor option must fail eagerly: status=%d\n%s", invalid.Status, invalid.Stderr)
  }
  if contributorCalls.Load() != contributorBefore {
    t.Fatalf("invalid contributor option must fail before walking files")
  }

  // Built-in rules that inspect external filesystem state must never opt into
  // type-aware or AST result caching.
  if scope := ruleFileCacheScope("boundaries/dependencies", LookupRule("boundaries/dependencies")); scope != publicrule.FileCacheNone {
    t.Fatalf("boundaries/dependencies file cache scope = %v, want FileCacheNone", scope)
  }
}
