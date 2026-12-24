package packagemanifest

import (
  "os"
  "path/filepath"
  "testing"
)

// TestPackageManifestAcceptsAByteOrderMark verifies that the Go manifest
// readers accept a package.json that starts with a UTF-8 byte order mark, as
// Node and TypeScript do.
//
// Windows PowerShell 5 writes the mark, and encoding/json rejects it, so a
// "type": "module" project's config was evaluated as CommonJS and compiler
// alias discovery failed.
//
//  1. Decode a marked manifest and read its fields.
//  2. Find "module" through a marked nearest manifest, and "commonjs" for one
//     without a type and for a malformed one, which still bounds the scope.
//  3. Find "module" above the working directory for a relative location.
//
// @evidence contracts/testing.md#behavioral-verification Calls Unmarshal and NearestType on authored manifests and asserts the decoded fields and package types.
// @evidence contracts/testing.md#independent-expectations Node's package-scope rule and the authored manifests define every expectation.
// @evidence contracts/testing.md#distinguishing-cases A marked manifest, a mark followed by malformed JSON, a marked module scope, a typeless scope, and a malformed scope that stops the walk.
// @evidence contracts/testing.md#execution-ownership This Go unit runs in-process on its own temporary tree.
func TestPackageManifestAcceptsAByteOrderMark(t *testing.T) {
  bom := "\xEF\xBB\xBF"
  var manifest struct {
    Name string `json:"name"`
    Type string `json:"type"`
  }
  if err := Unmarshal([]byte(bom+`{"name":"bom","type":"module"}`), &manifest); err != nil {
    t.Fatal(err)
  }
  if manifest.Name != "bom" || manifest.Type != "module" {
    t.Fatalf("marked manifest decoded as %+v", manifest)
  }
  if err := Unmarshal([]byte(bom+`{"name":`), &manifest); err == nil {
    t.Fatal("a marked malformed manifest decoded")
  }

  root := t.TempDir()
  write := func(file, text string) {
    t.Helper()
    if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  write(filepath.Join(root, "module", "package.json"), bom+`{"type":"module"}`)
  write(filepath.Join(root, "module", "typeless", "package.json"), bom+`{"name":"typeless"}`)
  write(filepath.Join(root, "module", "malformed", "package.json"), bom+`{"type":`)
  for location, want := range map[string]string{
    filepath.Join(root, "module", "src", "banner.config.js"):       "module",
    filepath.Join(root, "module", "typeless", "banner.config.js"):  "commonjs",
    filepath.Join(root, "module", "malformed", "banner.config.js"): "commonjs",
  } {
    if got := NearestType(location); got != want {
      t.Fatalf("NearestType(%q) = %q, want %q", location, got, want)
    }
  }

  // A relative location still climbs past the working directory.
  nested := filepath.Join(root, "module", "nested")
  if err := os.Mkdir(nested, 0o755); err != nil {
    t.Fatal(err)
  }
  t.Chdir(nested)
  if got := NearestType("banner.config.js"); got != "module" {
    t.Fatalf("NearestType of a relative location = %q, want module", got)
  }
}
