package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestResolveConfigTsgoReadsATypeScriptManifestWithAByteOrderMark verifies the
// config loader finds the project compiler through a `typescript` manifest
// that starts with a UTF-8 byte order mark.
//
// An editor or Windows PowerShell 5 can write the mark, and Node and
// TypeScript skip it. Decoding the raw bytes failed, so the loader lost the
// project compiler and the child had to discover one itself
// (samchon/ttsc#1945).
//
//  1. Seed a project install and prefix its `typescript` manifest with U+FEFF.
//  2. Assert the root's compiler is still resolved.
//
// @evidence contracts/testing.md#behavioral-verification resolveConfigTsgo returns the seeded project compiler when the only typescript manifest starts with a byte order mark.
// @evidence contracts/testing.md#independent-expectations Node and TypeScript skip a leading byte order mark in package.json, so the marked manifest names the same package; the seeded executable is an independently known fixture location.
// @evidence contracts/testing.md#distinguishing-cases The marked manifest differs from TestResolveConfigTsgoFallsBackToTheProjectRootAnchor's plain one only by U+FEFF, and an undecoded manifest resolves nothing.
// @evidence contracts/testing.md#execution-ownership This discoverable Go entry seeds a temporary install and calls configToolAnchors and resolveConfigTsgo in-process; the selected compiler path is observed without running the fixture.
func TestResolveConfigTsgoReadsATypeScriptManifestWithAByteOrderMark(t *testing.T) {
  shedConfigToolEnvironment(t)
  root := realpathIfPossible(t.TempDir())
  want := seedProjectTypeScript(t, root)
  manifest := filepath.Join(root, "node_modules", "typescript", "package.json")
  plain, err := os.ReadFile(manifest)
  if err != nil {
    t.Fatal(err)
  }
  writeFile(t, manifest, "\uFEFF"+string(plain))
  config := filepath.Join(root, "lint.config.ts")
  writeFile(t, config, "export default {};\n")

  if got := resolveConfigTsgo(configToolAnchors(config, root)); got != want {
    t.Fatalf("resolveConfigTsgo = %q, want the project compiler %q", got, want)
  }
}
