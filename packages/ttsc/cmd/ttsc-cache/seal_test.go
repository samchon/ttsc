package main

import (
  "bytes"
  "context"
  "crypto/sha256"
  "encoding/base64"
  "encoding/hex"
  "encoding/json"
  "net/http"
  "net/http/httptest"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestSealActions verifies that recorded actions become a pack another store
// can admit, and that an action nobody recorded stops the sealing.
//
//  1. Record two package bodies in an overlay, and write the action graph and
//     package receipts Go would print for them.
//  2. Seal them, then admit the served pack into an empty store through the
//     reported manifest digest.
//  3. Require both bodies as base hits and the graph's dependency edge, then add
//     an unrecorded build action and require a refusal without an output.
//
// @evidence contracts/testing.md#behavioral-verification Calls the production sealer over a real overlay, then the production preparation and lookup over its written pack and manifest.
// @evidence contracts/testing.md#independent-expectations The recorded action IDs and SHA-256 of literal bodies name every expected hit, and the authored graph names the only dependency edge.
// @evidence contracts/testing.md#distinguishing-cases A main and a standard package, an ignored link node and an unrecorded build node take different branches of the sealer.
// @evidence contracts/testing.md#execution-ownership The test owns temporary stores, authored receipts and one loopback server, and runs no Go command; the receipts keep the field names of go list -json and go build -debug-actiongraph.
func TestSealActions(t *testing.T) {
  root := t.TempDir()
  source := filepath.Join(root, "source")
  if err := os.MkdirAll(source, 0700); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(source, "tiny.go"), []byte("package tiny\n"), 0600); err != nil {
    t.Fatal(err)
  }
  digest := func(value []byte) string {
    sum := sha256.Sum256(value)
    return hex.EncodeToString(sum[:])
  }
  short := func(key byte) string {
    return base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{key}, 15))
  }
  bodies := map[string][]byte{
    strings.Repeat("a1", 32): []byte("standard archive"),
    strings.Repeat("b2", 32): []byte("main archive"),
  }
  overlay := filepath.Join(root, "overlay store")
  recording, err := openArtifactStore(overlay, nil)
  if err != nil {
    t.Fatal(err)
  }
  for actionID, body := range bodies {
    if _, err := recording.put(actionID, digest(body), int64(len(body)), bytes.NewReader(body)); err != nil {
      t.Fatal(err)
    }
  }
  if err := recording.close(); err != nil {
    t.Fatal(err)
  }
  write := func(name string, values ...any) string {
    t.Helper()
    var raw []byte
    for _, value := range values {
      encoded, err := json.Marshal(value)
      if err != nil {
        t.Fatal(err)
      }
      raw = append(append(raw, encoded...), '\n')
    }
    location := filepath.Join(root, name)
    if err := os.WriteFile(location, raw, 0600); err != nil {
      t.Fatal(err)
    }
    return location
  }
  graph := []graphAction{
    {ID: 0, Mode: "link", Package: "example.org/tiny", Deps: []int{1}, ActionID: short(0xd4)},
    {ID: 1, Mode: "build", Package: "example.org/tiny", Deps: []int{2}, ActionID: short(0xb2)},
    {ID: 2, Mode: "build", Package: "unsafe/std", ActionID: short(0xa1)},
  }
  served := filepath.Join(root, "sealed")
  server := httptest.NewServer(http.FileServer(http.Dir(served)))
  defer server.Close()
  tuple := packageartifacts.Tuple{
    GoVersion: "go1.26.0", GoToolSHA256: strings.Repeat("1", 64),
    GOOS: "linux", GOARCH: "amd64", CGOEnabled: "0",
    BuildFlags: []string{"-trimpath"}, ToolIDsSHA256: strings.Repeat("2", 64),
  }
  options := sealOptions{
    root: overlay, actionGraph: write("graph.json", graph),
    packages: write("packages.json",
      map[string]any{
        "ImportPath": "example.org/tiny", "Dir": source, "GoFiles": []string{"tiny.go"},
        "Module": map[string]any{"Path": "example.org/tiny", "Main": true},
      },
      map[string]any{"ImportPath": "unsafe/std", "Dir": source},
      map[string]any{"ImportPath": "example.org/unrecorded", "Dir": source},
    ),
    release: "1.0.0", sourceCommit: strings.Repeat("f", 40),
    packURLBase: server.URL, packName: "tiny", outputDir: served,
  }
  var output bytes.Buffer
  if err := sealActionsOf(tuple, options, &output); err != nil {
    t.Fatal(err)
  }
  var receipt struct {
    ManifestSHA256 string `json:"manifestSHA256"`
    Actions        int    `json:"actions"`
  }
  if err := json.Unmarshal(output.Bytes(), &receipt); err != nil || receipt.Actions != 2 {
    t.Fatalf("incorrect seal receipt: %s %v", &output, err)
  }

  manifest, err := loadTrustedManifest(filepath.Join(served, "manifest.json"), receipt.ManifestSHA256)
  if err != nil {
    t.Fatal(err)
  }
  consumer, err := openArtifactStore(filepath.Join(root, "consumer"), &manifest)
  if err != nil {
    t.Fatal(err)
  }
  defer consumer.close()
  if _, err := preparePacks(context.Background(), consumer, manifest, []string{"tiny"}); err != nil {
    t.Fatal(err)
  }
  for actionID, body := range bodies {
    _, location, found, err := consumer.get(actionID)
    if err != nil || !found {
      t.Fatalf("sealed action %s is not a hit: %v %v", actionID, found, err)
    }
    if raw, err := os.ReadFile(location); err != nil || !bytes.Equal(raw, body) {
      t.Fatalf("sealed body changed: %q %v", raw, err)
    }
  }
  for _, action := range manifest.Actions {
    inputs, role := "", "standard"
    if action.PackagePath == "example.org/tiny" {
      inputs, role = digest([]byte("standard archive")), "main"
    }
    if strings.Join(action.DirectInputs, " ") != inputs || action.ModuleRole != role {
      t.Errorf("%s lost its evidence: %+v", action.PackagePath, action)
    }
  }

  graph = append(graph, graphAction{ID: 3, Mode: "build", Package: "example.org/unrecorded", ActionID: short(0xc3)})
  options.actionGraph = write("unrecorded.json", graph)
  options.outputDir = filepath.Join(root, "refused")
  if err := sealActionsOf(tuple, options, &output); err == nil || !strings.Contains(err.Error(), "no recorded full body") {
    t.Fatalf("an unrecorded action was sealed: %v", err)
  }
  if _, err := os.Stat(options.outputDir); !os.IsNotExist(err) {
    t.Fatalf("a refused sealing left an output: %v", err)
  }
}
