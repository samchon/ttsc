package linthost

import (
  "os"
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestConfigCachePreservesPatternPrecedence verifies cached configuration
// retains the first matching string-content pattern after a disk round trip.
//
// A cold evaluation, its memory hit and a disk-only hit must select the same
// authored pattern. This direct cache-policy unit deliberately supplies an
// evaluator callback instead of starting a real script loader.
//
// 1. Decode an ordered JSON fixture through a call-counting evaluator.
// 2. Load cold, reuse memory, then reuse disk with an empty memory.
// 3. Execute each returned config and compare its full fixed file with a literal.
// 4. Name a missing folder of the project as TEMP. Require the installation's
// folder to serve two empty memories, and the missing folder to stay absent.
//
// @evidence contracts/testing.md#behavioral-verification loadCachedConfigEvaluation evaluates an ordered JSON fixture once and serves memory and disk hits. Each value is folded into a ConfigStore and run through the real string-content engine and fix applier. A repository-local TEMP stays absent while subsequent loads share one safe fallback result.
// @evidence contracts/testing.md#independent-expectations The literal first output follows Unicorn's first matching non-integer pattern policy. Exactly one evaluator call across cold/memory/disk phases follows cache reuse.
// @evidence contracts/testing.md#distinguishing-cases Cold evaluation contrasts with the unchanged memory hit and the hit of an empty memory. The latter must reuse disk without evaluating and preserve option order; each phase also requires an active error rule, exactly one finding/edit and an unchanged nonmatching literal.
// @evidence contracts/testing.md#execution-ownership This selected Go entry owns its named phases. JSON loading, cache policy, ConfigStore folding, parsing, engine execution and file rewriting occur directly in one Go process; the callback does not execute a config script, install a consumer or start a product host. The config memory and its disk folder belong to the test.
func TestConfigCachePreservesPatternPrecedence(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  root := t.TempDir()
  location := filepath.Join(root, "lint.config.cjs")
  content := "module.exports = {};\n"
  writeFile(t, location, content)
  payload := filepath.Join(root, "payload.json")
  writeFile(t, payload, `{"rules":{"unicorn/string-content":["error",{"patterns":{"foo$":"first","foo":"second"}}]}}`)
  temporary := t.TempDir()
  kept := configEvaluationsIn(temporary)
  calls := 0
  evaluate := func(string) (any, error) {
    calls++
    evaluated, err := loadJSONConfigEvaluation(payload)
    return evaluated.value, err
  }
  for _, phase := range []string{"cold", "memory hit", "disk hit"} {
    if phase == "disk hit" {
      kept = configEvaluationsIn(temporary)
    }
    t.Run(phase, func(t *testing.T) {
      value, err := loadCachedConfigValue(kept, location, evaluate)
      if err != nil {
        t.Fatalf("the load failed: %v", err)
      }
      if calls != 1 {
        t.Fatalf("want one evaluation across cache phases, got %d", calls)
      }
      store, err := collectConfigStore(value, root, location)
      if err != nil {
        t.Fatalf("collectConfigStore: %v", err)
      }
      engine := NewEngineWithResolver(store)
      if err := engine.ConfigError(); err != nil {
        t.Fatalf("NewEngineWithResolver: %v", err)
      }
      if engine.EnabledRules()["unicorn/string-content"] != SeverityError {
        t.Fatal("cached config did not enable string-content at error severity")
      }
      filePath := filepath.Join(root, phase+".ts")
      source := "const value = \"foo\";\nconst untouched = \"untouched\";\n"
      expected := "const value = \"first\";\nconst untouched = \"untouched\";\n"
      writeFile(t, filePath, source)
      engine.SetCurrentDirectory(root)
      file := parseTSFile(t, filePath, source)
      findings := engine.Run([]*shimast.SourceFile{file}, nil)
      if len(findings) != 1 || findings[0].Rule != "unicorn/string-content" || findings[0].Severity != SeverityError {
        t.Fatalf("want one string-content/error finding, got %+v", findings)
      }
      fixed, _, err := applyFindingFixes(findings, nil)
      if err != nil || fixed != 1 {
        t.Fatalf("want one applied edit, got %d, error %v", fixed, err)
      }
      actual, err := os.ReadFile(filePath)
      if err != nil {
        t.Fatalf("ReadFile: %v", err)
      }
      if string(actual) != expected {
        t.Fatalf("cached config output:\nwant %q\ngot  %q", expected, string(actual))
      }
    })
  }
  t.Run("project TEMP", func(t *testing.T) {
    forbidden := filepath.Join(root, ".tmp")
    if err := os.Mkdir(filepath.Join(root, "node_modules"), 0o755); err != nil {
      t.Fatal(err)
    }
    for range 2 {
      if _, err := loadCachedConfigValue(configEvaluationsIn(forbidden), location, evaluate); err != nil {
        t.Fatal(err)
      }
    }
    if calls != 2 {
      t.Fatalf("want one evaluation for each cache folder, got %d", calls)
    }
    if _, err := os.Lstat(forbidden); !os.IsNotExist(err) {
      t.Fatalf("project-local TEMP appeared or could not be checked: %v", err)
    }
  })
}
