package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

type incrementalTestProjectRule struct {
  runs *int
}

func (r incrementalTestProjectRule) Name() string           { return "test/incremental-project-counter" }
func (r incrementalTestProjectRule) NeedsTypeChecker() bool { return false }
func (r incrementalTestProjectRule) UsesProjectInputReader() bool {
  return true
}
func (r incrementalTestProjectRule) Check(_ *publicrule.ProjectContext) {
  *r.runs++
}

// TestCheckIncrementalReusesUnaffectedFilesAcrossInvocations Verifies one-shot
// lint checks reuse upstream build information and per-file lint findings
// across separate invocations, checking and linting only affected files after
// a private leaf edit while preserving every invalidation rule.
//
//  1. Run a cold check with type-aware file rules and a project rule, recording
//     the full checked and linted file counts.
//  2. Edit a private body in one leaf file and confirm only that leaf file is
//     checked and linted while the project rule still runs.
//  3. Verify exported type changes, diagnostics in unchanged files, global
//     augmentation edits, lint config edits, compiler option edits and corrupt
//     build information all produce the exact required diagnostics and counts.
//  4. Move and then delete the module a barrel re-exports, and confirm the
//     untouched importer gets its new lint finding and its new diagnostic.
//
// @evidence contracts/testing.md#behavioral-verification Exercises RunCheckWithIO directly across separate invocations sharing only the private incremental directory, observing real stdout/stderr diagnostics and check observation counts.
// @evidence contracts/testing.md#independent-expectations Expected checked/linted file counts (1 for a private leaf edit, >=2 for an exported type change, full project for global/option/corrupt cases) and TS2322 diagnostics derive directly from the authored fixture graph.
// @evidence contracts/testing.md#distinguishing-cases Separates private leaf edits, exported type edits, diagnostics in unchanged files, project-rule execution, global augmentation changes, lint config edits, compiler option changes, corrupt build information and a barrel whose target moved or vanished.
// @evidence contracts/testing.md#execution-ownership Owns temporary project and incremental directories in-process with buffered IO and restores the temporary project-rule registration via t.Cleanup.
func TestCheckIncrementalReusesUnaffectedFilesAcrossInvocations(t *testing.T) {
  root := t.TempDir()
  incDir := t.TempDir()
  write := func(name, body string) {
    t.Helper()
    full := filepath.Join(root, name)
    if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(full, []byte(body), 0o644); err != nil {
      t.Fatal(err)
    }
  }

  projectRuleRuns := 0
  adapter, err := inspectProjectContributor(incrementalTestProjectRule{runs: &projectRuleRuns})
  if err != nil {
    t.Fatal(err)
  }
  previous, existed := registeredProjectRules[adapter.name]
  registeredProjectRules[adapter.name] = adapter
  t.Cleanup(func() {
    if existed {
      registeredProjectRules[adapter.name] = previous
    } else {
      delete(registeredProjectRules, adapter.name)
    }
  })

  write("tsconfig.json", `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"strict":true,"noEmit":true,"target":"es2022","module":"esnext","types":[]},"include":["src"]}`)
  write("lint.config.json", `{"rules":{"no-var":"error","@typescript-eslint/no-floating-promises":"error","test/incremental-project-counter":"error"}}`)
  write("src/model.ts", "export interface Shape { value: number; }\n")
  write("src/consumer.ts", "import type { Shape } from './model';\nimport { leaf } from './leaf';\nexport const item: Shape = { value: 1 };\nexport const leafValue = leaf();\n")
  write("src/leaf.ts", "export function leaf(): number { const x = 1; return x; }\n")
  write("src/unused.ts", "export const unused = 42;\n")
  write("src/global.d.ts", "declare global { interface GlobalIncrementalMarker { tag: number; } }\nexport {};\n")

  type checkReport struct {
    status       int
    stderr       string
    checkedFiles int
    lintedFiles  int
  }
  run := func(step string) checkReport {
    t.Helper()
    obs := filepath.Join(t.TempDir(), step+".json")
    var stdout, stderr bytes.Buffer
    status := RunCheckWithIO([]string{
      "--cwd=" + root,
      "--tsconfig=tsconfig.json",
      "--plugins-json=" + lintManifestWithConfig(t, map[string]any{"configFile": "./lint.config.json"}),
      "--check-observations-json=" + obs,
      "--check-incremental-dir=" + incDir,
    }, &stdout, &stderr)
    raw, err := os.ReadFile(obs)
    if err != nil {
      t.Fatalf("%s: read observations: %v", step, err)
    }
    var env struct {
      CheckedFiles int `json:"checkedFiles"`
      LintedFiles  int `json:"lintedFiles"`
    }
    if err := json.Unmarshal(raw, &env); err != nil {
      t.Fatalf("%s: decode observations: %v", step, err)
    }
    return checkReport{
      status:       status,
      stderr:       stderr.String(),
      checkedFiles: env.CheckedFiles,
      lintedFiles:  env.LintedFiles,
    }
  }

  // 1. Cold check: checks all files and lints all 5 user files in src/.
  cold := run("cold")
  if cold.status != 0 {
    t.Fatalf("cold check failed: status=%d stderr=%s", cold.status, cold.stderr)
  }
  if cold.checkedFiles < 5 || cold.lintedFiles != 5 {
    t.Fatalf("cold counts: checked=%d linted=%d", cold.checkedFiles, cold.lintedFiles)
  }
  if projectRuleRuns != 1 {
    t.Fatalf("expected 1 project rule run on cold check, got %d", projectRuleRuns)
  }

  // 2. Private leaf edit: checks 1 file, lints 1 file, project rule still runs.
  write("src/leaf.ts", "export function leaf(): number { const x = 2; return x; }\n")
  leafEdit := run("leaf-edit")
  if leafEdit.status != 0 {
    t.Fatalf("leaf edit failed: status=%d stderr=%s", leafEdit.status, leafEdit.stderr)
  }
  if leafEdit.checkedFiles != 1 || leafEdit.lintedFiles != 1 {
    t.Fatalf("leaf edit expected checked=1 linted=1, got checked=%d linted=%d", leafEdit.checkedFiles, leafEdit.lintedFiles)
  }
  if projectRuleRuns != 2 {
    t.Fatalf("expected project rule to run on incremental cycle, got %d", projectRuleRuns)
  }

  // 3. Exported type change in model.ts rechecks dependent consumer.ts and reports TS2322.
  write("src/model.ts", "export interface Shape { value: string; }\n")
  modelEdit := run("model-edit")
  if modelEdit.status == 0 || !strings.Contains(modelEdit.stderr, "TS2322") || !strings.Contains(modelEdit.stderr, "consumer.ts") {
    t.Fatalf("model edit expected TS2322 in consumer.ts: status=%d stderr=%s", modelEdit.status, modelEdit.stderr)
  }
  if modelEdit.checkedFiles < 2 || modelEdit.checkedFiles >= cold.checkedFiles {
    t.Fatalf("model edit checked=%d (cold=%d)", modelEdit.checkedFiles, cold.checkedFiles)
  }

  // 4. Editing unrelated leaf.ts while consumer.ts is unchanged still reports TS2322 in consumer.ts.
  write("src/leaf.ts", "export function leaf(): number { const x = 3; return x; }\n")
  stillBroken := run("still-broken")
  if stillBroken.status == 0 || !strings.Contains(stillBroken.stderr, "TS2322") || !strings.Contains(stillBroken.stderr, "consumer.ts") {
    t.Fatalf("unchanged diagnostic was dropped: status=%d stderr=%s", stillBroken.status, stillBroken.stderr)
  }
  if stillBroken.checkedFiles != 1 || stillBroken.lintedFiles != 1 {
    t.Fatalf("leaf edit with unchanged diagnostic expected checked=1 linted=1, got checked=%d linted=%d", stillBroken.checkedFiles, stillBroken.lintedFiles)
  }

  // Repair model.ts.
  write("src/model.ts", "export interface Shape { value: number; }\n")
  repaired := run("repaired")
  if repaired.status != 0 {
    t.Fatalf("repaired check failed: status=%d stderr=%s", repaired.status, repaired.stderr)
  }

  // 5. Global augmentation edit rechecks the whole project.
  write("src/global.d.ts", "declare global { interface GlobalIncrementalMarker { tag: string; } }\nexport {};\n")
  globalEdit := run("global-edit")
  if globalEdit.status != 0 || globalEdit.checkedFiles != cold.checkedFiles {
    t.Fatalf("global augmentation expected full check (%d), got status=%d checked=%d", cold.checkedFiles, globalEdit.status, globalEdit.checkedFiles)
  }

  // 6. Lint config change relints all 5 user files.
  write("lint.config.json", `{"rules":{"no-var":"warn","@typescript-eslint/no-floating-promises":"error","test/incremental-project-counter":"error"}}`)
  configEdit := run("config-edit")
  if configEdit.status != 0 || configEdit.lintedFiles != 5 {
    t.Fatalf("lint config edit expected linted=5, got status=%d linted=%d", configEdit.status, configEdit.lintedFiles)
  }

  // 7. Compiler option change rechecks and relints the whole project.
  write("tsconfig.json", `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"strict":false,"noEmit":true,"target":"es2022","module":"esnext","types":[]},"include":["src"]}`)
  optionEdit := run("option-edit")
  if optionEdit.status != 0 || optionEdit.checkedFiles != cold.checkedFiles || optionEdit.lintedFiles != 5 {
    t.Fatalf("option edit expected full check=%d lint=5, got status=%d checked=%d linted=%d", cold.checkedFiles, optionEdit.status, optionEdit.checkedFiles, optionEdit.lintedFiles)
  }

  // 8. Corrupt build information causes a complete check and lint.
  if err := os.WriteFile(filepath.Join(incDir, "check.tsbuildinfo"), []byte("{not valid json"), 0o644); err != nil {
    t.Fatal(err)
  }
  corrupt := run("corrupt")
  if corrupt.status != 0 || corrupt.checkedFiles != cold.checkedFiles || corrupt.lintedFiles != 5 {
    t.Fatalf("corrupt buildinfo expected full check=%d lint=5, got status=%d checked=%d linted=%d", cold.checkedFiles, corrupt.status, corrupt.checkedFiles, corrupt.lintedFiles)
  }

  // 9. A barrel whose target moved changes what its importers see, although
  // neither the barrel nor an importer changed (samchon/ttsc#2222).
  write("src/provider.ts", "export function load(): number { return 1; }\n")
  write("src/barrel.ts", "export * from './provider';\n")
  write("src/caller.ts", "import { load } from './barrel';\nload();\n")
  if settled := run("barrel"); settled.status != 0 {
    t.Fatalf("barrel check failed: status=%d stderr=%s", settled.status, settled.stderr)
  }
  if err := os.Remove(filepath.Join(root, "src", "provider.ts")); err != nil {
    t.Fatal(err)
  }
  write("src/provider/index.ts", "export async function load(): Promise<number> { return 1; }\n")
  moved := run("barrel-moved")
  if moved.status == 0 || !strings.Contains(moved.stderr, "no-floating-promises") || !strings.Contains(moved.stderr, "caller.ts") {
    t.Fatalf("a moved barrel target kept the findings of its importer: status=%d stderr=%s", moved.status, moved.stderr)
  }
  if err := os.Remove(filepath.Join(root, "src", "provider", "index.ts")); err != nil {
    t.Fatal(err)
  }
  gone := run("barrel-target-gone")
  if gone.status == 0 || !strings.Contains(gone.stderr, "TS2305") || !strings.Contains(gone.stderr, "caller.ts") {
    t.Fatalf("a missing barrel target kept the diagnostics of its importer: status=%d stderr=%s", gone.status, gone.stderr)
  }
}
