package main

import (
  "encoding/json"
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "golang.org/x/tools/go/packages"
)

// TestAuditClosesOneTarget verifies the audit refuses a target until each of its
// gaps is generated, accepted or explained, and refuses one it cannot read.
//
// Each mode is a step of one repair. A mode that saw other gaps than the gate
// would leave a target that no command can close.
//
//  1. Check a bridge with one gap of each kind, and require all of them.
//  2. Generate the enum member, accept the functions and types, and require
//     only the gap that is left after each step.
//  3. Explain the root object, and require success, also after the baseline is
//     written again.
//  4. Break one input at a time, and require its reason.
//
// @evidence contracts/testing.md#behavioral-verification Runs the whole audit over real bridge sources and authored compiler packages, and reads the files it wrote through the next run.
// @evidence contracts/testing.md#independent-expectations The four gaps follow from the authored declarations, and the reason of each refusal is written in the case.
// @evidence contracts/testing.md#distinguishing-cases Each step removes one kind of gap and requires the others unchanged. Each broken input differs from the closed target in one file or loader.
// @evidence contracts/testing.md#execution-ownership The Go unit passes authored packages instead of the loaders that run the go command, and writes in its own temporary folder.
func TestAuditClosesOneTarget(t *testing.T) {
  upstream := upstreamPackages{}
  upstream.check(t, "core", `package core
type Mode int
const ( First Mode = iota; Second )
type Token struct{}
type Hidden struct{}
func Use(token *Token)
func Obtain() *Hidden
func Count() int
`)
  const bridge = `package core
import original "github.com/microsoft/TypeScript/tsc/internal/core"
type Mode = original.Mode
type Token = original.Token
const First = original.First
func Use(token *original.Token) { original.Use(token) }
`
  root := filepath.Join(t.TempDir(), "bridge")
  writeSource(t, root, "core/go.mod", "")
  shim := writeSource(t, root, "core/shim.go", bridge)
  baseline := filepath.Join(filepath.Dir(root), "baseline.json")
  linked := func(string) ([]*packages.Package, error) { return nil, nil }
  anchored := ""
  loaded := func(anchor string) (map[string]*packages.Package, error) {
    anchored = anchor
    return upstream, nil
  }
  options := auditOptions{shimRoot: root, anchor: "anchor", baseline: baseline}
  run := func(change func(*auditOptions)) error {
    selected := options
    change(&selected)
    return audit(selected, linked, loaded)
  }
  check := func(options *auditOptions) { options.check = true }
  const enum, function, escape, producer = "ENUM   core.Second", "FUNC   core.Count", "ESCAPE core.Hidden", "PRODUCER core.Token"
  requireGaps := func(step string, want ...string) {
    t.Helper()
    message := ""
    if err := run(check); err != nil {
      message = err.Error()
    }
    for _, gap := range []string{enum, function, escape, producer} {
      wanted := strings.Contains(strings.Join(want, "\n"), gap)
      if strings.Contains(message, gap) != wanted {
        t.Errorf("%s: %q is reported: %v, want %v\n%s", step, gap, !wanted, wanted, message)
      }
    }
    if (message == "") != (len(want) == 0) {
      t.Errorf("%s: the gate answers %q", step, message)
    }
  }

  requireGaps("untouched", enum, function, escape, producer)
  if anchored != "anchor" {
    t.Errorf("the packages were loaded at %q", anchored)
  }
  if err := run(func(*auditOptions) {}); err != nil {
    t.Errorf("a report of gaps failed: %v", err)
  }
  requireGaps("reported", enum, function, escape, producer)
  if err := run(func(options *auditOptions) { options.fix = true }); err != nil {
    t.Fatal(err)
  }
  requireGaps("generated", function, escape, producer)
  accept := func(options *auditOptions) { options.writeBaseline = true }
  if err := run(accept); err != nil {
    t.Fatal(err)
  }
  requireGaps("accepted", producer)
  accepted, found, err := readBaseline(baseline)
  if err != nil || !found {
    t.Fatalf("the baseline was not written: %v (%v)", found, err)
  }
  accepted.ProducerExemptions = map[string]string{"core.Token": "The caller owns its token."}
  explained, err := json.Marshal(accepted)
  if err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(baseline, explained, 0o644); err != nil {
    t.Fatal(err)
  }
  requireGaps("explained")
  if err := run(accept); err != nil {
    t.Fatal(err)
  }
  requireGaps("accepted again")

  refused := errors.New("go: updates to go.mod needed")
  if err := audit(options, func(string) ([]*packages.Package, error) { return nil, refused }, loaded); !errors.Is(err, refused) {
    t.Errorf("a bridge that does not load returned %v", err)
  }
  if err := audit(options, linked, func(string) (map[string]*packages.Package, error) { return nil, refused }); !errors.Is(err, refused) {
    t.Errorf("a compiler that does not load returned %v", err)
  }
  for _, broken := range []struct{ name, source, reason string }{
    {"a syntax error", "package core\nfunc {\n", "shim.go"},
    {"no gap", bridge + "var _ = 0\n", ""},
    {"a compiler package without types", strings.Replace(bridge, "\n", "\nimport _ \"github.com/microsoft/TypeScript/tsc/internal/gone\"\n", 1), "internal package gone has no loaded type information"},
  } {
    if err := os.WriteFile(shim, []byte(broken.source), 0o644); err != nil {
      t.Fatal(err)
    }
    if err := run(check); (err == nil) != (broken.reason == "") || err != nil && !strings.Contains(err.Error(), broken.reason) {
      t.Errorf("%s returned %v, want %q", broken.name, err, broken.reason)
    }
  }
  if err := os.WriteFile(shim, []byte(bridge), 0o644); err != nil {
    t.Fatal(err)
  }
  writeSource(t, root, "newcomer/shim.go", "package newcomer\n")
  if err := run(check); err == nil || !strings.Contains(err.Error(), "newcomer") {
    t.Errorf("an unregistered bridge returned %v", err)
  }
}
