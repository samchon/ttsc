package main

import (
  "bytes"
  "encoding/base64"
  "encoding/json"
  "io"
  "net/http"
  "net/http/httptest"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestRunArguments verifies which arguments each operation of the command
// accepts together.
//
// The tuple, a preparation and a Go build took flags of the publisher and
// dropped them, so a mistaken command ran as another one.
//
//  1. Run every operation with one argument missing, and with each argument of
//     another operation added.
//  2. Require the refusal of that operation, and no artifact root.
//  3. Verify a real manifest, and serve one client that closes at once.
//  4. Prepare a served pack, then serve its action to a client that names the
//     same manifest.
//  5. Give each accepted list one input that does not exist or is not trusted.
//
// @evidence contracts/testing.md#behavioral-verification Calls the production entry with argument lists, and looks for the root it must not create.
// @evidence contracts/testing.md#independent-expectations Each operation's required and foreign arguments are listed by hand, and its refusal is a literal.
// @evidence contracts/testing.md#distinguishing-cases Every refused list is one argument away from the operation's complete list, and an accepted list with an unusable input fails for that input.
// @evidence contracts/testing.md#execution-ownership The test owns temporary files and one loopback server; every refused list ends before a Go command, a transfer or a client could start.
func TestRunArguments(t *testing.T) {
  root := filepath.Join(t.TempDir(), "root")
  digest, receipt := strings.Repeat("a", 64), strings.Repeat("b", 32)
  values := map[string]string{
    "root": root, "manifest": "manifest.json", "manifest-sha256": digest, "prepare": "true", "packs": "base",
    "tuple": "true", "go": "go", "seal": "true", "merge": "true", "plan": "plan.json", "verify": "true",
    "actiongraph": "graph.json", "packages": "packages.json", "release": "1.0.0", "source-commit": "commit",
    "pack-url-base": "https://example.com", "pack-name": "base", "out": "out", "receipt-name": receipt,
  }
  refuse := func(t *testing.T, names []string, reason string) {
    t.Helper()
    arguments := []string{}
    for _, name := range names {
      arguments = append(arguments, "-"+name+"="+values[name])
    }
    var output bytes.Buffer
    if err := run(arguments, strings.NewReader(""), &output); err == nil || !strings.Contains(err.Error(), reason) || output.Len() != 0 {
      t.Errorf("%v: expected %q, got %v and %q", names, reason, err, output.String())
    }
  }
  for _, operation := range []struct {
    names   []string
    foreign []string
    reason  string
  }{
    {
      names: []string{"merge", "plan"}, reason: "supply only -merge and -plan",
      foreign: []string{"root", "manifest", "manifest-sha256", "prepare", "packs", "tuple", "go", "seal", "verify", "actiongraph", "packages", "release", "source-commit", "pack-url-base", "pack-name", "out", "receipt-name"},
    },
    {
      names: []string{"verify", "manifest", "manifest-sha256"}, reason: "supply only -verify",
      foreign: []string{"root", "prepare", "packs", "tuple", "go", "seal", "actiongraph", "packages", "release", "source-commit", "pack-url-base", "pack-name", "out", "receipt-name"},
    },
    {
      names:   []string{"seal", "root", "go", "actiongraph", "packages", "release", "source-commit", "pack-url-base", "pack-name", "out"},
      reason:  "incomplete or conflicting publisher seal",
      foreign: []string{"manifest", "manifest-sha256", "prepare", "tuple", "packs", "receipt-name"},
    },
    {
      names: []string{"tuple", "go"}, reason: "supply only -tuple and -go",
      foreign: []string{"root", "manifest", "manifest-sha256", "prepare", "packs", "plan", "actiongraph", "packages", "release", "source-commit", "pack-url-base", "pack-name", "out", "receipt-name"},
    },
    {
      names: []string{"prepare", "root", "manifest", "manifest-sha256", "packs"}, reason: "supply -root",
      foreign: []string{"go", "plan", "actiongraph", "packages", "release", "source-commit", "pack-url-base", "pack-name", "out", "receipt-name"},
    },
    {
      names: []string{"root"}, reason: "supply -root",
      foreign: []string{"packs", "go", "plan", "actiongraph", "packages", "release", "source-commit", "pack-url-base", "pack-name", "out"},
    },
  } {
    t.Run(operation.names[0], func(t *testing.T) {
      for index, missing := range operation.names {
        // Without its own flag an operation is another one.
        if values[missing] == "true" {
          continue
        }
        refuse(t, slices.Delete(slices.Clone(operation.names), index, index+1), operation.reason)
      }
      for _, foreign := range operation.foreign {
        refuse(t, append(slices.Clone(operation.names), foreign), operation.reason)
      }
    })
  }
  refuse(t, []string{"plan"}, "-plan belongs to another operation")
  refuse(t, []string{"root", "manifest"}, "supply -root")
  refuse(t, []string{"root", "manifest-sha256"}, "supply -root")
  refuse(t, []string{"root", "prepare"}, "supply -root")
  values["receipt-name"] = receipt[1:]
  refuse(t, []string{"root", "receipt-name"}, "-receipt-name takes")
  if err := run([]string{"-root", root, "extra"}, strings.NewReader(""), io.Discard); err == nil || !strings.Contains(err.Error(), `"extra" is no flag`) {
    t.Errorf("an argument that is no flag: %v", err)
  }
  if _, err := os.Stat(root); !os.IsNotExist(err) {
    t.Fatalf("a refused command created its root: %v", err)
  }

  manifest, trusted := writePublisher(t, "alpha", []publishedAction{{"a", "archive", "1"}}, nil, nil)
  var output bytes.Buffer
  if err := run([]string{"-verify", "-manifest", manifest, "-manifest-sha256", trusted}, strings.NewReader(""), &output); err != nil || output.Len() != 0 {
    t.Fatalf("a trusted manifest was refused: %v %q", err, output.String())
  }
  if err := run([]string{"-verify", "-manifest", manifest, "-manifest-sha256", digest}, strings.NewReader(""), &output); err == nil {
    t.Fatal("a manifest of another digest was verified")
  }
  if err := run([]string{"-root", root, "-receipt-name", receipt}, strings.NewReader(`{"ID":1,"Command":"close"}`+"\n"), &output); err != nil || !strings.Contains(output.String(), `{"ID":1}`) {
    t.Fatalf("a client that closes: %v %q", err, output.String())
  }
  if _, err := os.Stat(filepath.Join(root, "receipts", receipt)); err != nil {
    t.Fatalf("the named usage receipt is missing: %v", err)
  }

  var served http.Handler
  server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { served.ServeHTTP(w, r) }))
  defer server.Close()
  published, authority := writePublisher(t, "base", []publishedAction{{"a", "archive", "1"}}, func(manifest *packageartifacts.Manifest) {
    pack := &manifest.Packs[0]
    pack.URL = server.URL + "/base-" + pack.SHA256 + ".zip"
  }, nil)
  served = http.FileServer(http.Dir(filepath.Dir(published)))
  prepared := filepath.Join(t.TempDir(), "root")
  arguments := []string{"-root", prepared, "-manifest", published, "-manifest-sha256", authority}
  output.Reset()
  if err := run(append(slices.Clone(arguments), "-prepare", "-packs", "base"), strings.NewReader(""), &output); err != nil {
    t.Fatal(err)
  }
  var summary preparationReceipt
  if err := json.Unmarshal(output.Bytes(), &summary); err != nil || summary.DownloadedPacks != 1 || summary.DecodedBytes != int64(len("archive")) {
    t.Fatalf("the preparation reported %s: %v", output.String(), err)
  }
  key := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0xaa}, 32))
  client := `{"ID":1,"Command":"get","ActionID":"` + key + `"}` + "\n" + `{"ID":2,"Command":"close"}` + "\n"
  output.Reset()
  if err := run(arguments, strings.NewReader(client), &output); err != nil {
    t.Fatal(err)
  }
  lines := strings.Split(strings.TrimSpace(output.String()), "\n")
  var answer response
  if len(lines) != 3 {
    t.Fatalf("expected startup and two responses, got %q", lines)
  }
  if err := json.Unmarshal([]byte(lines[1]), &answer); err != nil || answer.Miss || answer.Err != "" {
    t.Fatalf("the prepared action was answered %s: %v", lines[1], err)
  }
  if body, err := os.ReadFile(answer.DiskPath); err != nil || string(body) != "archive" {
    t.Fatalf("the prepared body: %q %v", body, err)
  }

  missing := filepath.Join(t.TempDir(), "missing")
  for name, row := range map[string]struct {
    arguments []string
    reason    string
  }{
    "plan":     {[]string{"-merge", "-plan", "plan.json"}, "merge plan must be absolute"},
    "manifest": {[]string{"-verify", "-manifest", missing, "-manifest-sha256", digest}, "missing"},
    "publisher": {[]string{
      "-seal", "-root", "root", "-go", missing, "-actiongraph", "graph.json", "-packages", "packages.json", "-release", "1.0.0",
      "-source-commit", "commit", "-pack-url-base", "https://example.com", "-pack-name", "base", "-out", "out",
    }, "publisher paths must be absolute"},
    "executable": {[]string{"-tuple", "-go", missing}, "executable is missing"},
    "digest":     {[]string{"-root", missing, "-manifest", published, "-manifest-sha256", digest}, "differs from trusted release digest"},
    "pack":       {append(slices.Clone(arguments), "-prepare", "-packs", "other"), "unknown or repeated artifact pack"},
    "root":       {[]string{"-root", filepath.Join(published, "root")}, "manifest.json"},
  } {
    output.Reset()
    if err := run(row.arguments, strings.NewReader(""), &output); err == nil || !strings.Contains(err.Error(), row.reason) || output.Len() != 0 {
      t.Errorf("%s: expected %q, got %v and %q", name, row.reason, err, output.String())
    }
  }
  if _, err := os.Stat(missing); !os.IsNotExist(err) {
    t.Errorf("an untrusted manifest created a root: %v", err)
  }
}
