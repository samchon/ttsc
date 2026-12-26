package main

import (
  "bytes"
  "encoding/base64"
  "encoding/hex"
  "encoding/json"
  "io"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestSealPolicies verifies what sealing refuses, and which module version and
// role it records.
//
//  1. Seal one recorded action as the accepted neighbor of every refusal.
//  2. Change one receipt, source name, recorded action or body, and require the
//     reason.
//  3. Seal over the same pack without its manifest, then over a changed one.
//  4. Read the role and version of standard, main, dependency and replaced
//     modules.
//
// @evidence contracts/testing.md#behavioral-verification Calls the production sealer over a real overlay and authored Go receipts.
// @evidence contracts/testing.md#independent-expectations The reasons, roles and versions are literals.
// @evidence contracts/testing.md#distinguishing-cases Every refusal changes one property of the accepted sealing, and the replaced module carries another version than its replacement.
// @evidence contracts/testing.md#execution-ownership The test owns temporary stores and authored receipts, and runs no Go command.
func TestSealPolicies(t *testing.T) {
  actionID, body := strings.Repeat("a1", 32), "archive"
  outputID := digestBytes([]byte(body))
  raw, err := hex.DecodeString(actionID)
  if err != nil {
    t.Fatal(err)
  }
  tuple := packageartifacts.Tuple{
    GoVersion: "go1.26.0", GoToolSHA256: strings.Repeat("1", 64), GOOS: "linux", GOARCH: "amd64",
    CGOEnabled: "0", BuildFlags: []string{"-trimpath"}, ToolIDsSHA256: strings.Repeat("2", 64),
  }
  type receipt map[string]any
  record := func(t *testing.T, overlay, actionID string) {
    t.Helper()
    store, err := openArtifactStore(overlay, nil)
    if err != nil {
      t.Fatal(err)
    }
    defer store.close()
    if _, err := store.put(actionID, outputID, int64(len(body)), strings.NewReader(body)); err != nil {
      t.Fatal(err)
    }
  }
  // prepare writes an accepted sealing whose package has the given receipts.
  prepare := func(t *testing.T, receipts func(accepted receipt) []receipt) sealOptions {
    t.Helper()
    root := t.TempDir()
    source := filepath.Join(root, "source")
    if err := os.Mkdir(source, 0700); err != nil {
      t.Fatal(err)
    }
    for _, location := range []string{filepath.Join(source, "tiny.go"), filepath.Join(root, "outside.go")} {
      if err := os.WriteFile(location, []byte("package tiny\n"), 0600); err != nil {
        t.Fatal(err)
      }
    }
    options := sealOptions{
      root: filepath.Join(root, "overlay"), actionGraph: filepath.Join(root, "graph.json"),
      packages: filepath.Join(root, "packages.json"), release: "1.0.0", sourceCommit: strings.Repeat("f", 40),
      packURLBase: "http://127.0.0.1:1", packName: "tiny", outputDir: filepath.Join(root, "sealed"),
    }
    record(t, options.root, actionID)
    graph, err := json.Marshal([]graphAction{{Mode: "build", Package: "example.org/tiny", ActionID: base64.RawURLEncoding.EncodeToString(raw[:15])}})
    if err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(options.actionGraph, graph, 0600); err != nil {
      t.Fatal(err)
    }
    accepted := receipt{"ImportPath": "example.org/tiny", "Dir": source, "GoFiles": []string{"tiny.go"}}
    var packages bytes.Buffer
    for _, value := range receipts(accepted) {
      if err := json.NewEncoder(&packages).Encode(value); err != nil {
        t.Fatal(err)
      }
    }
    if err := os.WriteFile(options.packages, packages.Bytes(), 0600); err != nil {
      t.Fatal(err)
    }
    return options
  }
  only := func(accepted receipt) []receipt { return []receipt{accepted} }
  with := func(name string, value any) func(receipt) []receipt {
    return func(accepted receipt) []receipt {
      accepted[name] = value
      return []receipt{accepted}
    }
  }
  if err := sealActionsOf(tuple, prepare(t, only), io.Discard); err != nil {
    t.Fatal(err)
  }

  overwrite := func(content string) func(*testing.T, sealOptions) {
    return func(t *testing.T, options sealOptions) {
      t.Helper()
      if err := os.WriteFile(filepath.Join(options.root, "overlay", "bodies", outputID), []byte(content), 0600); err != nil {
        t.Fatal(err)
      }
    }
  }
  for name, row := range map[string]struct {
    receipts func(receipt) []receipt
    change   func(*testing.T, sealOptions)
    reason   string
  }{
    "missing receipt":   {receipts: with("ImportPath", "example.org/other"), reason: "no package receipt"},
    "duplicate receipt": {receipts: func(accepted receipt) []receipt { return []receipt{accepted, accepted} }, reason: "duplicate package receipt"},
    "incomplete":        {receipts: with("Dir", ""), reason: "incomplete package receipt"},
    "outside source":    {receipts: with("GoFiles", []string{"../outside.go"}), reason: "escaped package directory"},
    "outside embed":     {receipts: with("EmbedFiles", []string{"sub/../../outside.go"}), reason: "escaped package directory"},
    "same prefix": {receipts: only, reason: "ambiguous Go action prefix", change: func(t *testing.T, options sealOptions) {
      record(t, options.root, strings.Repeat("a1", 15)+strings.Repeat("ff", 17))
    }},
    "linked body": {receipts: only, reason: "changed", change: func(t *testing.T, options sealOptions) {
      file := filepath.Join(options.root, "overlay", "bodies", outputID)
      if err := os.Rename(file, file+".copy"); err != nil {
        t.Fatal(err)
      }
      if err := os.Symlink(outputID+".copy", file); err != nil {
        t.Skipf("cannot create a body link: %v", err)
      }
    }},
    "changed body": {receipts: only, change: overwrite("ARCHIVE"), reason: "failed verification"},
    "shorter body": {receipts: only, change: overwrite("arch"), reason: "changed"},
  } {
    t.Run(name, func(t *testing.T) {
      options := prepare(t, row.receipts)
      if row.change != nil {
        row.change(t, options)
      }
      if err := sealActionsOf(tuple, options, io.Discard); err == nil || !strings.Contains(err.Error(), row.reason) {
        t.Errorf("expected %q, got %v", row.reason, err)
      }
      if written, err := filepath.Glob(filepath.Join(options.outputDir, "*")); err != nil || len(written) != 0 {
        t.Errorf("a refused sealing left %v: %v", written, err)
      }
    })
  }

  options := prepare(t, only)
  seal := func() error {
    t.Helper()
    if err := os.RemoveAll(filepath.Join(options.outputDir, "manifest.json")); err != nil {
      t.Fatal(err)
    }
    return sealActionsOf(tuple, options, io.Discard)
  }
  for range 2 {
    if err := seal(); err != nil {
      t.Fatalf("sealing over the same pack: %v", err)
    }
  }
  packs, err := filepath.Glob(filepath.Join(options.outputDir, "tiny-*.zip"))
  if err != nil || len(packs) != 1 {
    t.Fatalf("sealed packs: %v %v", packs, err)
  }
  if err := os.WriteFile(packs[0], []byte("other"), 0600); err != nil {
    t.Fatal(err)
  }
  if err := seal(); err == nil || !strings.Contains(err.Error(), "existing publisher pack differs") {
    t.Fatalf("sealing over another pack: %v", err)
  }

  for module, expected := range map[string][3]string{
    `{}`: {"standard", "std", "go1.26.0"},
    `{"Module":{"Path":"example.org/tiny","Main":true}}`:                                                      {"main", "example.org/tiny", ""},
    `{"Module":{"Path":"example.org/used","Version":"v1.0.0"}}`:                                               {"dependency", "example.org/used", "v1.0.0"},
    `{"Module":{"Path":"example.org/used","Version":"v1.0.0","Replace":{"Path":"other","Version":"v2.0.0"}}}`: {"dependency", "example.org/used", "v2.0.0"},
  } {
    var value packageReceipt
    if err := json.Unmarshal([]byte(module), &value); err != nil {
      t.Fatal(err)
    }
    role, path, version := receiptRole(value, tuple.GoVersion)
    if [3]string{role, path, version} != expected {
      t.Errorf("%s: %s %s %s", module, role, path, version)
    }
  }
}
