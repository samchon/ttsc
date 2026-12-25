package compiler

import "github.com/microsoft/TypeScript/tsc/internal/execute/incremental"

// HeldFileInfo lets a case inspect the same record after the state advances
// to a new generation and releases the previous wrapper.
//
// @evidenceExclude contracts/testing.md#behavioral-verification This accessor only reads the record under test.
// @evidenceExclude contracts/testing.md#independent-expectations The caller decides which signature to expect.
// @evidenceExclude contracts/testing.md#distinguishing-cases The caller selects the file and the transition.
// @evidence contracts/testing.md#execution-ownership Only the calling unit retains the record.
func HeldFileInfo(s *ResidentDiagnostics, name string) *incremental.FileInfo {
  for _, file := range s.wrapper.GetProgram().GetSourceFiles() {
    if file.FileName().AsString() == name {
      info, _ := snapshotOf(s.wrapper).fileInfos.Load(file.PathKey())
      return info
    }
  }
  return nil
}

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
