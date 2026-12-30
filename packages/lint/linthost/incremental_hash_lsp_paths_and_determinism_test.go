package linthost

import (
  "encoding/json"
  "strings"
  "sync"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestIncrementalHashLspPathsAndDeterminism verifies four soundness fixes:
// incremental config hashes reflect resolved rule options/ignores/overrides,
// lsp-serve virtual-document filtering preserves Windows and colon-containing
// POSIX paths, concurrent trace-source opens stay race-free, and config
// validation reports lexicographically deterministic errors.
//
//  1. Compute lintIncrementalConfigHash for ConfigStores sharing identical
//     top-level ActiveRules/Enabled/Dependencies while varying rule options,
//     ignores, or file-scoped override severities; require distinct hashes.
//  2. Classify virtual URIs, file URIs, Windows drive paths, and colon POSIX
//     paths through isVirtualDocument.
//  3. Validate multiple unknown keys in sortImports, sortExports, and
//     file-scoped project rules across repeated iterations and require the
//     lexicographically first offending key every time.
//  4. Open lintTraceSource invocations concurrently across goroutines.
//
// @evidence contracts/testing.md#behavioral-verification Exercises lintIncrementalConfigHash, isVirtualDocument, expandSortImportsBlock, expandSortExportsBlock, ConfigStore.ResolveProjectRules, and lintTraceSource directly in-process.
// @evidence contracts/testing.md#independent-expectations Distinct rule options, ignores, or file overrides change lint output so their incremental hashes must differ; RFC 3986 scheme rules separate virtual URIs from drive/colon filesystem paths; sorted key iteration guarantees lexicographically first errors.
// @evidence contracts/testing.md#distinguishing-cases Covers option-only, ignore-only, and file-override hash deltas, virtual vs file vs Windows vs colon-POSIX paths, multi-key error ordering across 3 validators, and concurrent trace opens.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit using t.TempDir() with zero subprocesses or network calls.
func TestIncrementalHashLspPathsAndDeterminism(t *testing.T) {
  opts := &subcommandOpts{cwd: "/virtual/project", tsconfig: "tsconfig.json"}
  prog := &program{}
  makeStore := func(entries []ConfigEntry) *ConfigStore {
    return &ConfigStore{
      entries: entries,
      cache: residentRuleConfigState{
        dependencies: []configDependencyFingerprint{{
          Path:           "/virtual/project/lint.config.ts",
          Digest:         strings.Repeat("a", 64),
          IdentityStable: true,
          Kind:           configDependencyFile,
          Scope:          configDependencyWatch,
        }},
      },
    }
  }

  baseStore := makeStore([]ConfigEntry{{
    BaseDir: "/virtual/project",
    Rules:   RuleConfig{"default-case": SeverityError},
    Options: RuleOptionsMap{"default-case": json.RawMessage(`{"commentPattern":"^foo$"}`)},
  }})
  optChangedStore := makeStore([]ConfigEntry{{
    BaseDir: "/virtual/project",
    Rules:   RuleConfig{"default-case": SeverityError},
    Options: RuleOptionsMap{"default-case": json.RawMessage(`{"commentPattern":"^bar$"}`)},
  }})
  ignoreChangedStore := makeStore([]ConfigEntry{
    {BaseDir: "/virtual/project", Ignores: []string{"src/ignored.ts"}, IgnoreOnly: true},
    {
      BaseDir: "/virtual/project",
      Rules:   RuleConfig{"default-case": SeverityError},
      Options: RuleOptionsMap{"default-case": json.RawMessage(`{"commentPattern":"^foo$"}`)},
    },
  })
  overrideChangedStore := makeStore([]ConfigEntry{
    {
      BaseDir: "/virtual/project",
      Rules:   RuleConfig{"default-case": SeverityError},
      Options: RuleOptionsMap{"default-case": json.RawMessage(`{"commentPattern":"^foo$"}`)},
    },
    {
      BaseDir:          "/virtual/project",
      Files:            []string{"src/a.ts"},
      HasFilesSelector: true,
      Rules:            RuleConfig{"default-case": SeverityWarn},
    },
  })

  hashOf := func(store *ConfigStore) string {
    eng := NewEngineWithResolver(store)
    if err := eng.ConfigError(); err != nil {
      t.Fatalf("unexpected engine config error: %v", err)
    }
    hash, ok := lintIncrementalConfigHash(opts, prog, store, eng)
    if !ok || hash == "" {
      t.Fatalf("expected stable incremental config hash, got ok=%v hash=%q", ok, hash)
    }
    return hash
  }
  baseHash := hashOf(baseStore)
  if hashOf(optChangedStore) == baseHash {
    t.Errorf("lintIncrementalConfigHash ignored rule option change")
  }
  if hashOf(ignoreChangedStore) == baseHash {
    t.Errorf("lintIncrementalConfigHash ignored global ignores change")
  }
  if hashOf(overrideChangedStore) == baseHash {
    t.Errorf("lintIncrementalConfigHash ignored file-scoped override change")
  }
  if hashOf(baseStore) != baseHash {
    t.Errorf("lintIncrementalConfigHash is not deterministic for identical store")
  }

  for _, tc := range []struct {
    uri  string
    want bool
  }{
    {"untitled:Untitled-1", true},
    {"git:/repo/a.ts", true},
    {"vscode-notebook-cell://notebook/cell1", true},
    {"file:///repo/a.ts", false},
    {"FILE:///C:/repo/a.ts", false},
    {`C:\repo\src\a.ts`, false},
    {"c:/repo/src/a.ts", false},
    {"/tmp/dir:1/index.ts", false},
    {"dir/sub:name/file.ts", false},
    {"", false},
    {"plain.ts", false},
  } {
    if got := isVirtualDocument(tc.uri); got != tc.want {
      t.Errorf("isVirtualDocument(%q) = %v, want %v", tc.uri, got, tc.want)
    }
  }

  for iter := 0; iter < 20; iter++ {
    if _, _, err := expandSortImportsBlock(map[string]any{"zzz": true, "aaa": true, "mmm": true}); err == nil || !strings.Contains(err.Error(), `"aaa"`) {
      t.Errorf("iter %d: expandSortImportsBlock got %v, want key \"aaa\"", iter, err)
      break
    }
    if _, _, err := expandSortExportsBlock(map[string]any{"zzz": true, "aaa": true, "mmm": true}); err == nil || !strings.Contains(err.Error(), `"aaa"`) {
      t.Errorf("iter %d: expandSortExportsBlock got %v, want key \"aaa\"", iter, err)
      break
    }
    store := &ConfigStore{
      entries: []ConfigEntry{{
        BaseDir:          "/virtual",
        Files:            []string{"src/**/*.ts"},
        HasFilesSelector: true,
        Rules: RuleConfig{
          "custom/z-project": SeverityError,
          "custom/a-project": SeverityError,
          "custom/m-project": SeverityError,
        },
      }},
    }
    if _, err := store.ResolveProjectRules([]string{"custom/z-project", "custom/a-project", "custom/m-project"}); err == nil || !strings.Contains(err.Error(), `"custom/a-project"`) {
      t.Errorf("iter %d: ResolveProjectRules got %v, want \"custom/a-project\"", iter, err)
      break
    }
  }

  traceDir := t.TempDir()
  src := newLintTraceSource()
  var wg sync.WaitGroup
  for i := 0; i < 4; i++ {
    wg.Add(1)
    go func() {
      defer wg.Done()
      inv := src.invocation(traceDir)
      inv.record("ping", map[string]any{"ok": true})
    }()
  }
  wg.Wait()

  customReg := newRuleRegistry()
  customReg.rules["custom/local-rule"] = registered.rules["no-var"]
  directives := &lintInlineDirectives{
    records: []lintDirectiveRecord{{ruleList: []string{"custom/local-rule", "custom/unknown-rule"}}},
  }
  unknown := extractUnknownDirectiveRules(customReg, directives)
  if len(unknown) != 1 || unknown[0] != "custom/unknown-rule" {
    t.Errorf("extractUnknownDirectiveRules(customReg) = %v, want [custom/unknown-rule]", unknown)
  }

  // Verify publicrule import remains compatible (no unused import warning)
  var _ publicrule.Severity = publicrule.SeverityError
}
