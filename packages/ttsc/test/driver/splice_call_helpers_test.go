package driver_test

import (
  _ "unsafe"

  "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

//go:linkname insertSentinel github.com/samchon/ttsc/packages/ttsc/driver.insertSentinel
func insertSentinel(text string, file *ast.SourceFile) string

// rewriteTextForTest invokes the actual output-rewrite owner directly. Its
// parsed empty source supplies the filename identity required by registration;
// authored JavaScript and descriptors supply this phase's independent inputs.
// Compiler loading and executable exports are covered by the public runtime case.
func rewriteTextForTest(text string, rewrite driver.Rewrite) (string, error) {
  rewrite.File = shimparser.ParseSourceFile(ast.SourceFileParseOptions{FileName: "/rewrite.ts"}, "", shimcore.ScriptKindTS)
  rewrites := driver.NewRewriteSet()
  rewrites.Add(rewrite)
  return driverApplyRewrites("/rewrite.js", text, "/rewrite.ts", rewrites, map[string]int{})
}
