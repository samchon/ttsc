package graph

import (
  "os"
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDumpPathHostAndIncompleteDeclarations verifies cross-platform host path
// classification across Windows and POSIX rules, and ensures graph extraction
// handles incomplete syntax trees (a namespace without a body and a class
// missing its opening brace) cleanly without panicking.
//
//  1. Check dumpPathUsesHostFilesystemFor on Windows drive/UNC/POSIX paths and
//     on POSIX absolute/UNC/relative paths.
//  2. Build a graph over incomplete TypeScript declarations (`namespace Broken`
//     and `class Broken`) and assert graph extraction completes cleanly.
//
// @evidence contracts/testing.md#behavioral-verification Calls dumpPathUsesHostFilesystemFor, Build, moduleStatements and declarationBodyBoundary directly on parameterized OS strings and an incomplete 2-line TypeScript fixture.
// @evidence contracts/testing.md#independent-expectations Windows drive/UNC vs POSIX slash root classification follows each OS path grammar, and incomplete syntax nodes with missing bodies/braces must return cleanly without panicking.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes Windows drive, Windows UNC, POSIX absolute, POSIX UNC and relative paths across both OS parameters plus missing-body namespaces and missing-brace classes.
// @evidence contracts/testing.md#execution-ownership Pure Go unit test owned by package graph using t.TempDir with no subprocesses or native builds.
func TestDumpPathHostAndIncompleteDeclarations(t *testing.T) {
  pathCases := []struct {
    path string
    goos string
    want bool
  }{
    {path: "C:/repo/a.ts", goos: "windows", want: true},
    {path: "//server/share/a.ts", goos: "windows", want: true},
    {path: "/posix/a.ts", goos: "windows", want: false},
    {path: "/posix/a.ts", goos: "linux", want: true},
    {path: "//server/share/a.ts", goos: "linux", want: false},
    {path: "relative/a.ts", goos: "linux", want: false},
  }
  for _, tc := range pathCases {
    if got := dumpPathUsesHostFilesystemFor(tc.path, tc.goos); got != tc.want {
      t.Errorf("dumpPathUsesHostFilesystemFor(%q, %q) = %v, want %v", tc.path, tc.goos, got, tc.want)
    }
  }

  dir := t.TempDir()
  if err := os.WriteFile(filepath.Join(dir, "tsconfig.json"), []byte(`{"compilerOptions":{"noEmit":true}}`), 0o644); err != nil {
    t.Fatal(err)
  }
  incomplete := "namespace Broken\nclass MissingBrace\n"
  if err := os.WriteFile(filepath.Join(dir, "broken.ts"), []byte(incomplete), 0o644); err != nil {
    t.Fatal(err)
  }
  prog, _, err := driver.LoadProgram(dir, "tsconfig.json", driver.LoadProgramOptions{})
  if err != nil || prog == nil {
    t.Fatalf("LoadProgram(incomplete) = (%v, %v), want loaded program", prog, err)
  }
  defer func() { _ = prog.Close() }()

  built := Build(prog)
  if built == nil {
    t.Fatal("Build returned nil graph")
  }
  sf := prog.SourceFile(filepath.Join(dir, "broken.ts"))
  if sf == nil {
    t.Fatal("missing broken.ts source file")
  }
  for _, stmt := range sf.Statements.Nodes {
    if stmt.Kind == shimast.KindModuleDeclaration {
      _ = moduleStatements(stmt)
    }
    _, _ = declarationBodyBoundary(stmt)
  }
}
