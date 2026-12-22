package main

import (
  "bytes"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestRunArguments verifies which arguments each operation of the command
// accepts together.
//
//  1. Run every operation with one argument missing, and with each argument of
//     another operation added.
//  2. Require the refusal of that operation, and no artifact root.
//  3. Verify a real manifest, and serve one client that closes at once.
//
// @evidence contracts/testing.md#behavioral-verification Calls the production entry with argument lists, and looks for the root it must not create.
// @evidence contracts/testing.md#independent-expectations Each operation's required and foreign arguments are listed by hand, and its refusal is a literal.
// @evidence contracts/testing.md#distinguishing-cases Every refused list is one argument away from the operation's complete list, and two complete lists succeed.
// @evidence contracts/testing.md#execution-ownership The test owns temporary files; every refused list ends before a Go command, a transfer or a client could start.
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
      foreign: []string{"root", "manifest", "manifest-sha256", "prepare", "packs", "receipt-name"},
    },
    {
      names: []string{"root", "manifest", "manifest-sha256", "prepare", "packs"}, reason: "supply -root",
      foreign: []string{"receipt-name"},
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
  refuse(t, []string{"plan"}, "-plan requires -merge")
  refuse(t, nil, "supply -root")
  refuse(t, []string{"root", "packs"}, "supply -root")
  refuse(t, []string{"root", "prepare"}, "supply -root")
  values["receipt-name"] = receipt[1:]
  refuse(t, []string{"root", "receipt-name"}, "supply -root")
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
}
