package linthost

import (
  "encoding/json"
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestRuleCorpusStorybookNoUninstalledAddons verifies an authored manifest fixture for storybook/no-uninstalled-addons.
//
// Addon config validation depends on resolving the nearest package.json, which the generic virtual corpus helper
// cannot model. This test materializes a tiny Storybook config tree and keeps the rule's filesystem branch covered.
// The manifest is read as Node reads it, so one saved with a UTF-8 byte order mark declares the same addons
// (samchon/ttsc#1945).
//
// 1. Write package.json with one declared Storybook addon dependency, plain and then with a byte order mark.
// 2. Parse .storybook/main.ts containing one declared addon and one absent addon, and assert only storybook/no-uninstalled-addons reports the missing addon literal, for both manifests.
// 3. List addons by subpath, object, path and ignored name, also behind `as const` and `satisfies`, and assert only the absent package is reported.
// 4. Name another manifest by a path relative to the project, which declares the absent addon only.
//
// @evidence contracts/testing.md#behavioral-verification Engine.Run resolves the nearest fixture package manifest and reports only missing addon-essentials, keeping manifest-declared addon-links clean.
// @evidence contracts/testing.md#independent-expectations The authored devDependencies contains addon-links only; addon-essentials is independently absent, which determines the exact annotated rule/severity/line.
// @evidence contracts/testing.md#distinguishing-cases Manifest-declared and absent addon declarations share one config source; isolated fixture lookup interprets dependencies instead of checking committed repository text. The marked manifest differs from the plain one only by U+FEFF, and an undecoded manifest declares no addon, so the declared addon would be reported too.
// @evidence contracts/testing.md#execution-ownership TestRuleCorpusStorybookNoUninstalledAddons owns these explicit variants as one Go unit entry; actual engine and fixture lookup run in the shared Go process without an installed Storybook host.
func TestRuleCorpusStorybookNoUninstalledAddons(t *testing.T) {
  for name, mark := range map[string]string{"plain": "", "byte order mark": "\uFEFF"} {
    t.Run(name, func(t *testing.T) {
      dir := t.TempDir()
      writeFile(t, filepath.Join(dir, "package.json"), mark+`{"devDependencies":{"@storybook/addon-links":"latest"}}`)
      source := "export default {\n  addons: [\n    \"@storybook/addon-links\",\n    // expect: storybook/no-uninstalled-addons error\n    \"@storybook/addon-essentials\",\n  ],\n};\n"
      file := parseTSFile(t, filepath.Join(dir, ".storybook", "main.ts"), source)
      expected := parseRuleExpectations(t, source)
      findings := NewEngine(RuleConfig{"storybook/no-uninstalled-addons": SeverityError}).Run([]*shimast.SourceFile{file}, nil)
      if err := validateSemanticRuleFindings(RuleConfig{"storybook/no-uninstalled-addons": SeverityError}, findings); err != nil {
        t.Fatalf("invalid addon findings: %v", err)
      }
      actual := normalizeRuleFindings(file, findings)
      if len(actual) != len(expected) {
        t.Fatalf("want %v, got %v", expected, actual)
      }
      for i := range expected {
        if actual[i] != expected[i] {
          t.Fatalf("[%d]: want %+v, got %+v; all findings=%+v", i, expected[i], actual[i], actual)
        }
      }
      // The real sibling package lookup crosses OS path semantics; recording only
      // after the exact finding comparison keeps the platform harness trustworthy.
      recordFindingBehavioralWitnesses(t, findings, behavioralWitnessPlatform)

      // A subpath or a file name still names its package, and a path names none.
      forms := "export const addons = ['@storybook/addon-links/register', '@storybook/addon-links/preset.js', { name: '@storybook/addon-links' }, './local', '/root/local', 'C:/local', 'skipped', { name: 'absent' }, name]"
      engine, err := newRuleSnapshotEngine("storybook/no-uninstalled-addons", json.RawMessage(`{"ignore":["skipped"]}`))
      if err != nil {
        t.Fatal(err)
      }
      for _, end := range []string{";", " as const;", " satisfies unknown[];"} {
        text := forms + end
        findings = engine.Run([]*shimast.SourceFile{parseTSFile(t, filepath.Join(dir, ".storybook", "main.ts"), text)}, nil)
        if len(findings) != 1 || text[findings[0].Pos:findings[0].End] != "'absent'" {
          t.Fatalf("the forms of an addon before %q give %+v, want only the absent one", end, findings)
        }
      }

      writeFile(t, filepath.Join(dir, "config", "package.json"), mark+`{"dependencies":{"@storybook/addon-essentials":"latest"}}`)
      engine, err = newRuleSnapshotEngine("storybook/no-uninstalled-addons", json.RawMessage(`{"packageJsonLocation":"config/package.json"}`))
      if err != nil {
        t.Fatal(err)
      }
      engine.SetCurrentDirectory(dir)
      findings = engine.Run([]*shimast.SourceFile{file}, nil)
      if len(findings) != 1 || source[findings[0].Pos:findings[0].End] != `"@storybook/addon-links"` {
        t.Fatalf("a manifest named relative to the project gives %+v, want only the addon it leaves out", findings)
      }
    })
  }
}
