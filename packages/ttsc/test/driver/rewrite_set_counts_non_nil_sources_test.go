package driver_test

import (
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverRewriteSetCountsNonNilSources Verifies RewriteSet counts every
// rewrite that has a source, and ignores one without.
//
// Collectors may skip a call site before they register its rewrite, so an entry
// without a source is not an error. The count tells a host whether anything is
// left to patch, so it counts rewrites rather than files.
//
//  1. Add a rewrite without a source, and require an empty set.
//  2. Add two rewrites of one source and one of another.
//  3. Require three.
//
// @evidence contracts/testing.md#behavioral-verification RewriteSet.Add and Len run on authored entries, and both counts are checked.
// @evidence contracts/testing.md#independent-expectations The counts are the numbers of entries this case adds with a source.
// @evidence contracts/testing.md#distinguishing-cases An entry without a source contrasts with three that have one, over two files.
// @evidence contracts/testing.md#execution-ownership This Go unit works on parsed sources in memory, without a Program or a file.
func TestDriverRewriteSetCountsNonNilSources(t *testing.T) {
  rewrites := driver.NewRewriteSet()
  rewrites.Add(driver.Rewrite{RootName: "missing", Method: "call"})
  if rewrites.Len() != 0 {
    t.Fatalf("a rewrite without a source counted: %d", rewrites.Len())
  }
  for _, name := range []string{"/first.ts", "/first.ts", "/second.ts"} {
    file := shimparser.ParseSourceFile(ast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute(name)}, "", shimcore.ScriptKindTS)
    rewrites.Add(driver.Rewrite{File: file, RootName: "plugin", Method: "make"})
  }
  if rewrites.Len() != 3 {
    t.Fatalf("counted %d rewrites, want 3", rewrites.Len())
  }
}
