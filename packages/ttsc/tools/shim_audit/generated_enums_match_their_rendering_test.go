package main

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  "golang.org/x/tools/go/packages"
)

// TestGeneratedEnumsMatchTheirRendering verifies the gate refuses an enum output
// that differs from a fresh rendering in any byte.
//
// The closure of a family only asks whether each member is public. Two members
// with each other's value close it as well, and every plugin that compares them
// decides wrong (#3808).
//
//  1. Generate two members, and require the gate to pass.
//  2. Change the output in one way at a time, and require the gate to name it.
//  3. Hand the members to an authored file, and require the empty output gone.
//  4. Generate again, and require the gate to pass.
//
// @evidence contracts/testing.md#behavioral-verification Runs the audit in its generating and checking modes over real bridge files.
// @evidence contracts/testing.md#independent-expectations Every changed byte is authored in the case, and the unchanged output must pass.
// @evidence contracts/testing.md#distinguishing-cases Each changed output still publishes both members, so the closure alone accepts it.
// @evidence contracts/testing.md#execution-ownership The Go unit passes authored packages instead of the loaders that run the go command, and writes in its own temporary folder.
func TestGeneratedEnumsMatchTheirRendering(t *testing.T) {
  upstream := upstreamPackages{}
  upstream.check(t, "core", "package core\ntype Mode int\nconst ( First Mode = iota; Second; Third )\n")
  const header = "package core\nimport original \"github.com/microsoft/TypeScript/tsc/internal/core\"\ntype Mode = original.Mode\nconst First = original.First\n"
  root := t.TempDir()
  shim := writeSource(t, root, "core/shim.go", header)
  run := func(options auditOptions) error {
    options.shimRoot, options.baseline = root, filepath.Join(root, "baseline.json")
    return audit(options,
      func(string) ([]*packages.Package, error) { return nil, nil },
      func(string) (map[string]*packages.Package, error) { return upstream, nil })
  }
  output := filepath.Join(root, "core", "enums_gen.go")
  requireStale := func(name string) {
    t.Helper()
    if err := run(auditOptions{check: true}); err == nil || !strings.Contains(err.Error(), "stale generated files") || !strings.Contains(err.Error(), output) {
      t.Errorf("%s: the gate returned %v", name, err)
    }
  }
  if err := run(auditOptions{fix: true}); err != nil {
    t.Fatal(err)
  }
  if err := run(auditOptions{check: true}); err != nil {
    t.Fatalf("the generated output was refused: %v", err)
  }
  generated, err := os.ReadFile(output)
  if err != nil {
    t.Fatal(err)
  }
  for _, edit := range []struct{ name, before, after string }{
    {"exchanged values", "Second = innercore.Second\n  Third  = innercore.Third", "Second = innercore.Third\n  Third  = innercore.Second"},
    {"a changed comment", "DO NOT EDIT", "Edit freely"},
    {"a changed space", "Third  =", "Third ="},
    {"a line at the end", ")\n", ")\n\n"},
  } {
    changed := strings.Replace(string(generated), edit.before, edit.after, 1)
    if changed == string(generated) {
      t.Fatalf("%s: the output has no %q:\n%s", edit.name, edit.before, generated)
    }
    if err := os.WriteFile(output, []byte(changed), 0o644); err != nil {
      t.Fatal(err)
    }
    requireStale(edit.name)
  }

  if err := os.WriteFile(shim, []byte(header+"const Second = original.Second\nconst Third = original.Third\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  requireStale("an output that nothing needs")
  if err := run(auditOptions{fix: true}); err != nil {
    t.Fatal(err)
  }
  if err := run(auditOptions{check: true}); err != nil {
    t.Errorf("an authored family was refused: %v", err)
  }
}
