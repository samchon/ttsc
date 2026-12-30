package main

import (
  "errors"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "golang.org/x/tools/go/packages"
)

// TestAuditRefusesAnIncompleteInput verifies a bridge or a compiler package that
// cannot be read stops the audit instead of leaving fewer gaps.
//
// Whatever the audit does not see, it does not report. A skipped file or package
// would therefore pass the gate.
//
//  1. Select the expected packages of a complete load, without their neighbors.
//  2. Name each package that failed or is missing.
//  3. Refuse a source that does not parse, in both kinds of bridge folders, a
//     file in place of a folder, and an absent root.
//
// @evidence contracts/testing.md#behavioral-verification Calls the package selection and the source scans with one defect each and requires the error.
// @evidence contracts/testing.md#independent-expectations The authored load result and files fix which names an error must hold.
// @evidence contracts/testing.md#distinguishing-cases The complete load differs from the refused one in two packages, and each broken tree in one file.
// @evidence contracts/testing.md#execution-ownership The Go unit builds load results in memory and writes in its own temporary folders. It runs no go command.
func TestAuditRefusesAnIncompleteInput(t *testing.T) {
  expected := auditedInternalPackages()
  for _, suffix := range []string{"compiler", "vfs/osvfs", "execute/incremental"} {
    if !slices.Contains(expected, suffix) {
      t.Errorf("the audit does not expect %s: %q", suffix, expected)
    }
  }

  upstream := upstreamPackages{}
  for _, suffix := range []string{"core", "ast", "neighbor"} {
    upstream.check(t, suffix, "package "+suffix+"\n")
  }
  core, ast := upstream["core"], upstream["ast"]
  core.Imports = map[string]*packages.Package{"neighbor": upstream["neighbor"]}
  selected, err := selectInner([]*packages.Package{core, ast, core}, []string{"core", "ast"})
  if err != nil || len(selected) != 2 || selected["core"] != core || selected["ast"] != ast {
    t.Errorf("selected %v (%v)", selected, err)
  }
  ast.Errors = []packages.Error{{Msg: "undefined: Node"}}
  selected, err = selectInner([]*packages.Package{core, ast}, []string{"core", "vfs", "ast"})
  if err == nil || selected != nil {
    t.Fatalf("an incomplete load selected %v", selected)
  }
  if _, list, _ := strings.Cut(err.Error(), "\n"); !strings.Contains(err.Error(), "2 internal package(s)") || !strings.Contains(list, "undefined: Node\n  vfs: did not load") {
    t.Errorf("the incomplete load returned %v", err)
  }

  for _, file := range []string{"core/shim.go", "astnav/bridge.go"} {
    root := t.TempDir()
    writeSource(t, root, file, "package broken\nfunc {\n")
    if _, err := scanShimReachable(root); err == nil || !strings.Contains(err.Error(), filepath.Base(file)) {
      t.Errorf("%s was scanned: %v", file, err)
    }
  }
  occupied := t.TempDir()
  writeSource(t, occupied, "core", "a file\n")
  if _, err := scanShimReachable(occupied); err == nil {
    t.Error("a file was scanned as a bridge folder")
  }
  if err := checkShimDirCoverage(filepath.Join(occupied, "absent")); !errors.Is(err, os.ErrNotExist) {
    t.Errorf("an absent bridge root returned %v", err)
  }
}
