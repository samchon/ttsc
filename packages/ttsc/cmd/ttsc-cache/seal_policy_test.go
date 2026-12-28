package main

import (
  "bytes"
  "encoding/base64"
  "encoding/hex"
  "encoding/json"
  "errors"
  "fmt"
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
//  2. Change one argument, input file, receipt, source name, recorded action or
//     body, and require the reason.
//  3. Seal over the same pack with and without its manifest, then over a changed
//     one.
//  4. Read the role and version of standard, main, dependency and replaced
//     modules.
//  5. Take the length of a file, of a pack name and of the receipts to its limit
//     and past it.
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

  write := func(t *testing.T, location, content string) {
    t.Helper()
    if err := os.WriteFile(location, []byte(content), 0600); err != nil {
      t.Fatal(err)
    }
  }
  folder := func(t *testing.T, location string) {
    t.Helper()
    if err := errors.Join(os.RemoveAll(location), os.Mkdir(location, 0700)); err != nil {
      t.Fatal(err)
    }
  }
  overwrite := func(content string) func(*testing.T, *sealOptions) {
    return func(t *testing.T, options *sealOptions) {
      t.Helper()
      write(t, filepath.Join(options.root, "overlay", "bodies", outputID), content)
    }
  }
  graph := func(content string) func(*testing.T, *sealOptions) {
    return func(t *testing.T, options *sealOptions) { write(t, options.actionGraph, content) }
  }
  packages := func(content string) func(*testing.T, *sealOptions) {
    return func(t *testing.T, options *sealOptions) { write(t, options.packages, content) }
  }
  for name, row := range map[string]struct {
    receipts func(receipt) []receipt
    change   func(*testing.T, *sealOptions)
    reason   string
  }{
    "missing receipt":   {receipts: with("ImportPath", "example.org/other"), reason: "no package receipt"},
    "duplicate receipt": {receipts: func(accepted receipt) []receipt { return []receipt{accepted, accepted} }, reason: "duplicate package receipt"},
    "incomplete":        {receipts: with("Dir", ""), reason: "incomplete package receipt"},
    "outside source":    {receipts: with("GoFiles", []string{"../outside.go"}), reason: "escaped package directory"},
    "outside embed":     {receipts: with("EmbedFiles", []string{"sub/../../outside.go"}), reason: "escaped package directory"},
    "same prefix": {receipts: only, reason: "ambiguous Go action prefix", change: func(t *testing.T, options *sealOptions) {
      record(t, options.root, strings.Repeat("a1", 15)+strings.Repeat("ff", 17))
    }},
    "linked body": {receipts: only, reason: "changed", change: func(t *testing.T, options *sealOptions) {
      file := filepath.Join(options.root, "overlay", "bodies", outputID)
      if err := os.Rename(file, file+".copy"); err != nil {
        t.Fatal(err)
      }
      if err := os.Symlink(outputID+".copy", file); err != nil {
        t.Skipf("cannot create a body link: %v", err)
      }
    }},
    "changed body": {receipts: only, change: overwrite("ARCHIVE"), reason: "failed verification: artifact body differs from its record"},
    "missing graph": {receipts: only, reason: "graph.json", change: func(t *testing.T, options *sealOptions) {
      if err := os.Remove(options.actionGraph); err != nil {
        t.Fatal(err)
      }
    }},
    "graph folder": {receipts: only, reason: "publisher input exceeds byte policy", change: func(t *testing.T, options *sealOptions) {
      folder(t, options.actionGraph)
    }},
    "malformed graph": {receipts: only, change: graph("{"), reason: "decode Go action graph"},
    "empty graph":     {receipts: only, change: graph("[]"), reason: "graph exceeds publisher policy"},
    "no build":        {receipts: only, change: graph(`[{"ID":1,"Mode":"link"}]`), reason: "no recorded package actions"},
    "missing packages": {receipts: only, reason: "packages.json", change: func(t *testing.T, options *sealOptions) {
      if err := os.Remove(options.packages); err != nil {
        t.Fatal(err)
      }
    }},
    "packages folder": {receipts: only, reason: "package receipts exceed", change: func(t *testing.T, options *sealOptions) {
      folder(t, options.packages)
    }},
    "malformed packages": {receipts: only, change: packages("{"), reason: "decode package receipt"},
    "missing source":     {receipts: with("GoFiles", []string{"absent.go"}), reason: "absent.go"},
    "source folder": {receipts: with("GoFiles", []string{"folder"}), reason: "unreadable or too large", change: func(t *testing.T, options *sealOptions) {
      folder(t, filepath.Join(filepath.Dir(options.root), "source", "folder"))
    }},
    "damaged index": {receipts: only, reason: "invalid overlay mapping", change: func(t *testing.T, options *sealOptions) {
      write(t, filepath.Join(options.root, "overlay", "actions", actionID), "damaged")
    }},
    "two lengths": {receipts: only, reason: "conflicting lengths", change: func(t *testing.T, options *sealOptions) {
      second := strings.Repeat("b2", 32)
      value := mapping{OutputID: outputID, Size: int64(len(body)) + 1}
      index, err := json.Marshal(overlayRecord{mapping: value, Binding: value.binding(second)})
      if err != nil {
        t.Fatal(err)
      }
      write(t, filepath.Join(options.root, "overlay", "actions", second), string(index))
      nodes := []graphAction{}
      for id, key := range []byte{0xa1, 0xb2} {
        short := base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{key}, 15))
        nodes = append(nodes, graphAction{ID: id, Mode: "build", Package: "example.org/tiny", ActionID: short})
      }
      raw, err := json.Marshal(nodes)
      if err != nil {
        t.Fatal(err)
      }
      write(t, options.actionGraph, string(raw))
    }},
    "root below a file": {receipts: only, reason: "graph.json", change: func(_ *testing.T, options *sealOptions) {
      options.root = filepath.Join(options.actionGraph, "root")
    }},
    "output below a file": {receipts: only, reason: "graph.json", change: func(_ *testing.T, options *sealOptions) {
      options.outputDir = filepath.Join(options.actionGraph, "sealed")
    }},
    "no release": {receipts: only, reason: "manifest rejected", change: func(_ *testing.T, options *sealOptions) {
      options.release = ""
    }},
    "shorter body": {receipts: only, change: overwrite("arch"), reason: "changed"},
  } {
    t.Run(name, func(t *testing.T) {
      options := prepare(t, row.receipts)
      if row.change != nil {
        row.change(t, &options)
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
  published := filepath.Join(options.outputDir, "manifest.json")
  write(t, published, "published")
  if err := sealActionsOf(tuple, options, io.Discard); !errors.Is(err, os.ErrExist) {
    t.Errorf("sealing over a manifest: %v", err)
  }
  if raw, err := os.ReadFile(published); err != nil || string(raw) != "published" {
    t.Errorf("a refused sealing changed the manifest: %q %v", raw, err)
  }
  packs, err := filepath.Glob(filepath.Join(options.outputDir, "tiny-*.zip"))
  if err != nil || len(packs) != 1 {
    t.Fatalf("sealed packs: %v %v", packs, err)
  }
  if err := os.WriteFile(packs[0], []byte("other"), 0600); err != nil {
    t.Fatal(err)
  }
  if err := seal(); err == nil || !strings.Contains(err.Error(), "existing publisher pack differs from sealed bytes") {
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

  file := filepath.Join(t.TempDir(), "file")
  write(t, file, "four")
  if value, err := hashFile(file, 4); err != nil || value != (fileDigest{digestBytes([]byte("four")), 4}) {
    t.Errorf("a pack at its limit: %+v %v", value, err)
  }
  if _, err := hashFile(file, 3); err == nil {
    t.Error("a pack over its limit was hashed")
  }
  if raw, err := readBoundedFile(file, 4); err != nil || string(raw) != "four" {
    t.Errorf("an input at its limit: %q %v", raw, err)
  }
  if _, err := readBoundedFile(file, 3); err == nil {
    t.Error("an input over its limit was read")
  }
  for name, valid := range map[string]bool{
    "": false, "a-0": true, "A": false, "a/b": false, "a.b": false,
    strings.Repeat("a", 80): true, strings.Repeat("a", 81): false,
  } {
    if validPackName(name) != valid {
      t.Errorf("pack name %q: valid=%v", name, !valid)
    }
  }
  for count, refused := range map[int]bool{100000: false, 100001: true} {
    var lines strings.Builder
    for index := range count {
      fmt.Fprintf(&lines, "{\"ImportPath\":\"p%d\",\"Dir\":\"d\"}\n", index)
    }
    write(t, file, lines.String())
    receipts, err := readPackageReceipts(file)
    if (err != nil) != refused || err == nil && len(receipts) != count {
      t.Errorf("%d package receipts: %d read, %v", count, len(receipts), err)
    }
  }

  // These arguments end before a Go command could start.
  complete := prepare(t, only)
  complete.goBinary = filepath.Join(t.TempDir(), "go")
  if err := SealRecordedActions(complete); err == nil || !strings.Contains(err.Error(), "executable is missing") {
    t.Errorf("sealing without a Go executable: %v", err)
  }
  for name, change := range map[string]func(*sealOptions){
    "root":     func(options *sealOptions) { options.root = "root" },
    "output":   func(options *sealOptions) { options.outputDir = "sealed" },
    "graph":    func(options *sealOptions) { options.actionGraph = "graph.json" },
    "packages": func(options *sealOptions) { options.packages = "packages.json" },
    "name":     func(options *sealOptions) { options.packName = "../tiny" },
  } {
    changed := complete
    change(&changed)
    if err := SealRecordedActions(changed); err == nil || !strings.Contains(err.Error(), "must be absolute") {
      t.Errorf("sealing with an unsafe %s: %v", name, err)
    }
  }
}
