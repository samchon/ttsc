package linthost

import (
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestFormatPolicySelectsRulesAndFiles verifies which rules a format and a fix
// command apply to a file, for every way a project can configure them.
//
// Format runs format rules alone and brings its own defaults. Fix also applies
// lint edits, but formats only what a `format` block configured. A file that no
// entry covers, or that an entry excludes, keeps its text.
//
//  1. Build the engine of each command from the config objects of a row, base
//     first, as `extends` orders them.
//  2. Apply it to one source with a lint violation and missing semicolons.
//  3. Require the authored text and the file's resolved state.
//
// @evidence contracts/testing.md#behavioral-verification The engine constructors of both commands decide every text; the resolver's Ignored and OutOfScope flags are read for each file.
// @evidence contracts/testing.md#independent-expectations Texts and flags are authored from the documented contract of `format`, `rules`, `files` and `ignores`.
// @evidence contracts/testing.md#distinguishing-cases One source separates lint edits from format edits, defaults from a configured block, and an excluded file from its covered neighbor.
// @evidence contracts/testing.md#execution-ownership Configuration objects and texts stay in memory. Only the editor row writes a settings file, into a folder the test removes.
func TestFormatPolicySelectsRulesAndFiles(t *testing.T) {
  const source = "var legacy = 1\nJSON.stringify(legacy)\nexport {}\n"
  const formatted = "var legacy = 1;\nJSON.stringify(legacy);\nexport {};\n"
  const linted = "let legacy = 1\nJSON.stringify(legacy)\nexport {}\n"
  const both = "let legacy = 1;\nJSON.stringify(legacy);\nexport {};\n"
  semi := map[string]any{"semi": true}
  noVar := map[string]any{"no-var": "error"}
  type file struct {
    name                string
    ignored, outOfScope bool
    format, fix         string
  }
  for _, row := range []struct {
    name    string
    configs []map[string]any
    files   []file
  }{
    {
      name:  "no config",
      files: []file{{name: "src/main.ts", format: formatted, fix: source}},
    },
    {
      name:    "empty config",
      configs: []map[string]any{{}},
      files:   []file{{name: "src/main.ts", format: formatted, fix: source}},
    },
    {
      name:    "rules without a format block",
      configs: []map[string]any{{"rules": noVar}},
      files:   []file{{name: "src/main.ts", format: formatted, fix: linted}},
    },
    {
      name:    "scoped rules without a format block",
      configs: []map[string]any{{"files": []any{"src/**"}, "rules": noVar}},
      files: []file{
        {name: "src/main.ts", format: formatted, fix: linted},
        {name: "other/main.ts", outOfScope: true, format: source, fix: source},
      },
    },
    {
      name:    "rules beside a format block",
      configs: []map[string]any{{"rules": noVar, "format": semi}},
      files:   []file{{name: "src/main.ts", format: formatted, fix: both}},
    },
    {
      name:    "ignores alone",
      configs: []map[string]any{{"ignores": []any{"src/ignored.ts"}}},
      files: []file{
        {name: "src/ignored.ts", ignored: true, format: source, fix: source},
        {name: "src/included.ts", format: formatted, fix: source},
      },
    },
    {
      name:    "ignores beside rules and a format block",
      configs: []map[string]any{{"ignores": []any{"src/ignored.ts"}, "rules": noVar, "format": semi}},
      files: []file{
        {name: "src/ignored.ts", ignored: true, format: source, fix: source},
        {name: "src/included.ts", format: formatted, fix: both},
      },
    },
    {
      name:    "ignores beside files",
      configs: []map[string]any{{"files": []any{"src/**"}, "ignores": []any{"src/generated/**"}, "format": semi}},
      files: []file{
        {name: "src/generated/model.ts", outOfScope: true, format: source, fix: source},
        {name: "src/main.ts", format: formatted, fix: formatted},
      },
    },
    {
      // Another entry that covers the file does not lend it the block.
      name:    "scoped format block beside rules for every file",
      configs: []map[string]any{{"rules": noVar}, {"files": []any{"tests/**"}, "format": semi}},
      files: []file{
        {name: "src/main.ts", format: source, fix: linted},
        {name: "tests/unit.ts", format: formatted, fix: both},
      },
    },
    {
      name: "global child of a base that ignores the file",
      configs: []map[string]any{
        {"files": []any{"src/**"}, "ignores": []any{"src/generated/**"}, "format": semi},
        {"format": semi},
      },
      files: []file{{name: "src/generated/model.ts", format: formatted, fix: formatted}},
    },
    {
      name: "overlapping entries that each ignore the other's file",
      configs: []map[string]any{
        {
          "files":   []any{filepath.Join("src", "base.ts"), "src/child.ts"},
          "ignores": []any{filepath.Join("src", "child.ts")},
          "format":  semi,
        },
        {
          "files":   []any{"src/base.ts", filepath.Join("src", "child.ts")},
          "ignores": []any{"src/base.ts"},
          "format":  semi,
        },
      },
      files: []file{
        {name: "src/base.ts", format: formatted, fix: formatted},
        {name: "src/child.ts", format: formatted, fix: formatted},
        {name: "src/outside.ts", outOfScope: true, format: source, fix: source},
      },
    },
  } {
    t.Run(row.name, func(t *testing.T) {
      root := t.TempDir()
      var rules RuleResolver = RuleConfig{}
      if row.configs != nil {
        store := &ConfigStore{resolutionRoot: root}
        for _, config := range row.configs {
          parsed, err := collectConfigStore(config, root, "")
          if err != nil {
            t.Fatal(err)
          }
          store.entries = append(store.entries, parsed.entries...)
        }
        rules = store
      }
      formatter := newMemoryFormatter(t, rules, root)
      fixer, err := newFixEngine(rules, root)
      if err != nil {
        t.Fatal(err)
      }
      for _, f := range row.files {
        path := filepath.Join(root, filepath.FromSlash(f.name))
        resolved := rules.ResolveRules(path)
        if resolved.Ignored != f.ignored || resolved.OutOfScope != f.outOfScope {
          t.Errorf("%s: ignored=%t outOfScope=%t, want %t and %t",
            f.name, resolved.Ignored, resolved.OutOfScope, f.ignored, f.outOfScope)
        }
        if got := formatInMemory(t, formatter, path, source).text; got != f.format {
          t.Errorf("%s: format gave %q, want %q", f.name, got, f.format)
        }
        fixed, settled := source, false
        for pass := 0; pass < maxFixPasses && !settled; pass++ {
          findings := fixer.Run([]*shimast.SourceFile{parseSourceText(t, path, fixed)}, nil)
          next, applied := applyFindingFixesToText(fixed, findings)
          fixed, settled = next, applied == 0
        }
        if fixed != f.fix || !settled {
          t.Errorf("%s: fix gave %q (settled=%t), want %q", f.name, fixed, settled, f.fix)
        }
      }
    })
  }

  // A command names no document, so a section for one language stays unread. A
  // configured block leaves every editor setting unread.
  t.Run("editor settings", func(t *testing.T) {
    root := t.TempDir()
    writeFile(t, filepath.Join(root, ".vscode", "settings.json"),
      `{ "editor.tabSize": 3, "[typescript]": { "editor.tabSize": 4 } }`)
    block, err := collectConfigStore(map[string]any{"format": map[string]any{}}, root, "")
    if err != nil {
      t.Fatal(err)
    }
    for _, c := range []struct {
      rules RuleResolver
      want  string
    }{
      {rules: RuleConfig{}, want: "function outer() {\n   const value = 1;\n}\n"},
      {rules: block, want: "function outer() {\n  const value = 1;\n}\n"},
    } {
      got := formatInMemory(t, newMemoryFormatter(t, c.rules, root), filepath.Join(root, "main.ts"),
        "function outer() {\n     const value = 1\n}\n")
      if got.text != c.want {
        t.Errorf("format gave %q, want %q", got.text, c.want)
      }
    }
  })

  // Moving an export is an option; the default keeps the authored order.
  exports := "type Local = string;\nexport type Public = Local;\n"
  assertFormatCases(t, map[string]any{}, []formatCase{{name: "exports by default", src: exports}})
  assertFormatCases(t, map[string]any{"sortExports": true}, []formatCase{{
    name: "exports on request",
    src:  exports,
    want: "export type Public = Local;\ntype Local = string;\n",
  }})
}
