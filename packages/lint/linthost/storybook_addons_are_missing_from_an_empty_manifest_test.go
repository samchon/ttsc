package linthost

import (
  "encoding/json"
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestStorybookAddonsAreMissingFromAnEmptyManifest verifies
// storybook/no-uninstalled-addons tells a manifest without packages from a
// manifest that it could not read.
//
// It once took both for unknown, so a project that installs nothing got no
// report for any addon.
//
//  1. Name an addon and give manifests without a package, with another package
//     and with that addon.
//  2. Require a report for the first two only.
//  3. Name a manifest that is absent or broken and require silence.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the registered rule, which reads the manifest from the disk, and returns its findings.
// @evidence contracts/testing.md#independent-expectations The dependencies written in each manifest decide whether the addon is installed.
// @evidence contracts/testing.md#distinguishing-cases An empty object, empty dependencies, another package, the addon itself, an absent and a broken manifest.
// @evidence contracts/testing.md#execution-ownership Each manifest lies in one temporary folder, and no Storybook is installed.
func TestStorybookAddonsAreMissingFromAnEmptyManifest(t *testing.T) {
  root := t.TempDir()
  file := parseTSFile(t, filepath.Join(root, ".storybook", "main.ts"), "export default { addons: ['@storybook/addon-a11y'] };\n")
  for name, row := range map[string]struct {
    manifest string
    want     int
  }{
    "empty":           {`{}`, 1},
    "no-dependencies": {`{"dependencies":{},"devDependencies":{}}`, 1},
    "other-package":   {`{"dependencies":{"react":"1"}}`, 1},
    "installed":       {`{"devDependencies":{"@storybook/addon-a11y":"1"}}`, 0},
    "broken":          {`{"dependencies"`, 0},
    "absent":          {"", 0},
  } {
    if row.manifest != "" {
      writeFile(t, filepath.Join(root, name+".json"), row.manifest)
    }
    engine, err := newRuleSnapshotEngine("storybook/no-uninstalled-addons", json.RawMessage(`{"packageJsonLocation":"`+name+`.json"}`))
    if err != nil {
      t.Fatal(err)
    }
    engine.SetCurrentDirectory(root)
    if got := len(engine.Run([]*shimast.SourceFile{file}, nil)); got != row.want {
      t.Errorf("the %s manifest gives %d reports, want %d", name, got, row.want)
    }
  }
}
