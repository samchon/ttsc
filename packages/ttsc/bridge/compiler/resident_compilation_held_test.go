package compiler

import "github.com/microsoft/TypeScript/tsc/internal/tspath"

// HeldProgram shows the cases of package compiler_test what c keeps between two
// compiles: its Program, whether that Program's changes were compared, and how
// many replacements of its host lie on each other. Those cases stand outside
// this package, because the command they compile with imports it.
//
// @evidenceExclude contracts/testing.md#behavioral-verification The function reads the state that the cases judge.
// @evidenceExclude contracts/testing.md#independent-expectations The function expects nothing.
// @evidenceExclude contracts/testing.md#distinguishing-cases The function decides no case.
// @evidence contracts/testing.md#execution-ownership In-package Go test code that starts no process.
func HeldProgram(c *ResidentCompilation) (program *Program, settled bool, replacements int) {
  if c.program != nil {
    host := c.program.Host()
    for replaced, ok := host.(*parsedFileHost); ok; replaced, ok = host.(*parsedFileHost) {
      host = replaced.CompilerHost
      replacements++
    }
  }
  return c.program, c.state.Settled(), replacements
}

// HeldImporters returns how many files c holds a set of importers for, and how
// many importers upstream names for file when it is asked now.
//
// @evidenceExclude contracts/testing.md#behavioral-verification The function reads the state that the cases judge.
// @evidenceExclude contracts/testing.md#independent-expectations The function expects nothing.
// @evidenceExclude contracts/testing.md#distinguishing-cases The function decides no case.
// @evidence contracts/testing.md#execution-ownership In-package Go test code that starts no process.
func HeldImporters(c *ResidentCompilation, file tspath.PathKey) (held, asked int) {
  snapshot := snapshotOf(c.state.wrapper)
  held = len(*snapshot.importers())
  for range incrementalGetReferencedBy(snapshot.references(), file) {
    asked++
  }
  return held, asked
}
