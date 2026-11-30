//go:build !js || !wasm

package linthost

import (
  "bytes"
  "path/filepath"
  "testing"
)

// TestCheckInstalledTypeScriptIsOnlyLintedWhenSelected verifies that an installed
// implementation remains a compiler input and needs explicit selection for lint.
//
//  1. Import an installed package whose type entry is an implementation file.
//  2. Check that TypeScript reports its bad assignment without a no-var finding.
//  3. Select the file directly and check that both diagnostics are reported.
//
// @evidence contracts/testing.md#behavioral-verification RunCheckWithIO uses the real compiler and rule engine. The implicit run reports TS2322 in the installed source without no-var. The explicit run restores no-var and preserves TS2322.
// @evidence contracts/testing.md#independent-expectations The fixture assigns a string to a number-typed var, which independently violates TypeScript assignment and the enabled no-var rule. The import proves this file remains in the Program.
// @evidence contracts/testing.md#distinguishing-cases The same file is first a dependency and then an explicit root. With the consumer file unchanged, the expected lint difference depends on selection; linked workspace sources are covered by TestWorkspaceLinkResolvesASiblingPackageToItsSource.
// @evidence contracts/testing.md#execution-ownership This Go unit calls the native check entry with separate streams and uses an authored temporary package and JSON rule config, without a package installation or plugin build.
func TestCheckInstalledTypeScriptIsOnlyLintedWhenSelected(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  root := t.TempDir()
  dependency := filepath.Join(root, "node_modules", "fixture-raw")
  writeFile(t, filepath.Join(dependency, "package.json"), `{"name":"fixture-raw","types":"./index.ts"}`)
  writeFile(t, filepath.Join(dependency, "index.ts"), `export var value: number = "wrong";`)
  writeFile(t, filepath.Join(root, "src", "main.ts"), `export { value } from "fixture-raw";`)
  seedLintRules(t, root, map[string]string{"no-var": "error"})

  for _, fixture := range []struct {
    name      string
    extraRoot string
    linted    bool
  }{
    {name: "imported"},
    {name: "selected", extraRoot: `,"node_modules/fixture-raw/index.ts"`, linted: true},
  } {
    t.Run(fixture.name, func(t *testing.T) {
      writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"module":"NodeNext","skipLibCheck":true},"files":["src/main.ts"`+fixture.extraRoot+`]}`)
      var stdout, stderr bytes.Buffer
      status := RunCheckWithIO([]string{
        "--cwd", root, "--plugins-json", lintManifest(t), "--workspace-projects",
        "--check-observations-json", filepath.Join(t.TempDir(), "check.json"),
      }, &stdout, &stderr)
      report := stderr.String()
      if status != 2 || !diagnosticOutputContains(report, "TS2322") || !diagnosticOutputContains(report, "index.ts") || diagnosticOutputContains(report, "[no-var]") != fixture.linted {
        t.Fatalf("status %d, diagnostics: %s", status, report)
      }
    })
  }
}
